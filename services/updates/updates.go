// Package updates implements the splash-screen auto-updater.
//
// GitHub Releases is the update channel. Every push to main publishes a
// stable release (0.1.<run-number>), checked at every launch, with two
// tracks chosen by the running version:
//
//   - stable installs (e.g. 0.1.25) follow the latest-release API;
//   - beta installs (0.1.0-beta.N, published by pushes before stable-
//     per-push) follow the newest release of any kind, which is now a
//     stable one — so they move onto the stable track at their next
//     update.
//
// Per-asset digests provide integrity and asset URLs are permanent. No
// credentials are involved anywhere.
//
// This package is used internally by App.Initialize — it is not a
// bound Wails service and generates no frontend bindings.
package updates

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"runtime"
	"strings"

	"golang.org/x/mod/semver"
)

const (
	releaseAPI  = "https://api.github.com/repos/fhcmedia/neoprojector/releases/latest"
	releasesAPI = "https://api.github.com/repos/fhcmedia/neoprojector/releases?per_page=30"
)

// Info describes an applicable update.
type Info struct {
	Version string // without the leading "v"
	Asset   string
	URL     string
	SHA256  string // hex digest reported by the release API
	Size    int64
}

type ghRelease struct {
	TagName    string    `json:"tag_name"`
	Draft      bool      `json:"draft"`
	Prerelease bool      `json:"prerelease"`
	Assets     []ghAsset `json:"assets"`
}

type ghAsset struct {
	Name   string `json:"name"`
	Digest string `json:"digest"`
	Size   int64  `json:"size"`
	URL    string `json:"browser_download_url"`
}

// Check returns the newest release on current's track (stable, or beta
// for prerelease versions — see the package doc) if it is newer than
// current, nil when already up to date (or when the track is empty).
// The caller owns the timeout via ctx — the splash passes a short one
// so an offline machine never hangs at boot.
func Check(ctx context.Context, current string) (*Info, error) {
	cur := "v" + strings.TrimPrefix(current, "v")
	if !semver.IsValid(cur) {
		return nil, fmt.Errorf("current version %q is not semver", current)
	}

	var rel *ghRelease
	var err error
	if semver.Prerelease(cur) != "" {
		rel, err = fetchNewest(ctx)
	} else {
		// the releases/latest page redirect costs no API quota (60 an hour per address,
		// shared by every machine behind the church's internet); only call the API
		// when that page names a newer version
		tag, perr := latestTag(ctx)
		if perr == nil && semver.IsValid(tag) && semver.Compare(tag, cur) <= 0 {
			return nil, nil
		}
		if perr == nil && semver.IsValid(tag) {
			if info, derr := fromDownloads(ctx, tag); derr == nil {
				return info, nil
			}
		}
		rel, err = fetchLatest(ctx)
	}
	if err != nil || rel == nil {
		return nil, err
	}
	suffix, err := assetSuffix()
	if err != nil {
		return nil, err
	}
	return evaluate(rel, cur, suffix)
}

// evaluate decides whether rel is an applicable update over the
// current version cur ("v"-prefixed): nil when rel is not newer, an
// Info when it is and carries a digest-bearing asset for this
// platform, an error when the release is malformed for our purposes.
func evaluate(rel *ghRelease, cur, suffix string) (*Info, error) {
	if !semver.IsValid(rel.TagName) || semver.Compare(rel.TagName, cur) <= 0 {
		return nil, nil
	}
	for _, a := range rel.Assets {
		if !strings.HasSuffix(a.Name, suffix) {
			continue
		}
		digest, ok := strings.CutPrefix(a.Digest, "sha256:")
		if !ok || digest == "" {
			return nil, fmt.Errorf("asset %s has no sha256 digest", a.Name)
		}
		return &Info{
			Version: strings.TrimPrefix(rel.TagName, "v"),
			Asset:   a.Name,
			URL:     a.URL,
			SHA256:  digest,
			Size:    a.Size,
		}, nil
	}
	return nil, fmt.Errorf("release %s has no asset matching %q", rel.TagName, suffix)
}

const latestPage = "https://github.com/fhcmedia/neoprojector/releases/latest"

var downloadBase = "https://github.com/fhcmedia/neoprojector/releases/download/"

// fromDownloads builds the update from the release's files alone, without the
// API: the zip and the .sha256 the release workflow publishes beside it. The API
// allows 60 calls an hour per internet address, and the church PC ran out
// (403) checking every minute.
func fromDownloads(ctx context.Context, tag string) (*Info, error) {
	suffix, err := assetSuffix()
	if err != nil {
		return nil, err
	}
	ver := strings.TrimPrefix(tag, "v")
	name := "neoprojector-" + ver + suffix
	url := downloadBase + tag + "/" + name
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url+".sha256", nil)
	if err != nil {
		return nil, err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("checksum: %s", resp.Status)
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
	digest := strings.ToLower(strings.Fields(string(body) + " ")[0])
	if len(digest) != 64 || strings.Trim(digest, "0123456789abcdef") != "" {
		return nil, fmt.Errorf("checksum file for %s is malformed", name)
	}
	return &Info{Version: ver, Asset: name, URL: url, SHA256: digest}, nil
}

// latestTag reads the newest stable release tag from where the releases/latest
// page redirects (…/releases/tag/v0.1.52), without the API.
func latestTag(ctx context.Context) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, latestPage, nil)
	if err != nil {
		return "", err
	}
	c := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := c.Do(req)
	if err != nil {
		return "", err
	}
	resp.Body.Close()
	loc := resp.Header.Get("Location")
	i := strings.LastIndex(loc, "/tag/")
	if resp.StatusCode/100 != 3 || i < 0 {
		return "", fmt.Errorf("releases page: %s", resp.Status)
	}
	return loc[i+len("/tag/"):], nil
}

func fetchLatest(ctx context.Context) (*ghRelease, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, releaseAPI, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	// 404 = the repo has prereleases only (or none) — nothing to offer.
	if resp.StatusCode == http.StatusNotFound {
		return nil, nil
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("release API: %s", resp.Status)
	}
	var rel ghRelease
	if err := json.NewDecoder(resp.Body).Decode(&rel); err != nil {
		return nil, err
	}
	return &rel, nil
}

// fetchNewest returns the highest-versioned published release,
// prereleases included (the beta track).
func fetchNewest(ctx context.Context) (*ghRelease, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, releasesAPI, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("release API: %s", resp.Status)
	}
	var rels []ghRelease
	if err := json.NewDecoder(resp.Body).Decode(&rels); err != nil {
		return nil, err
	}
	return newestRelease(rels), nil
}

// newestRelease picks the highest semver tag among published (non-
// draft) releases. Semver orders 0.1.0-beta.19 above 0.1.0-beta.13 and
// a stable 0.1.0 above every 0.1.0-beta.N, so a beta install also moves
// onto the stable release once one is cut. nil when there is none.
func newestRelease(rels []ghRelease) *ghRelease {
	var best *ghRelease
	for i := range rels {
		r := &rels[i]
		if r.Draft || !semver.IsValid(r.TagName) {
			continue
		}
		if best == nil || semver.Compare(r.TagName, best.TagName) > 0 {
			best = r
		}
	}
	return best
}

// assetSuffix must match the artifact names release.yml produces.
func assetSuffix() (string, error) {
	switch runtime.GOOS {
	case "darwin":
		return "-mac.zip", nil
	case "windows":
		return "-windows.zip", nil
	case "linux":
		return "-linux.tar.gz", nil
	}
	return "", fmt.Errorf("no release asset for %s", runtime.GOOS)
}

// Apply downloads the update, verifies its digest, swaps the install,
// and relaunches — it does not return on success. Every error path
// leaves the current install untouched so the caller can boot normally
// on the running version.
func Apply(ctx context.Context, info *Info, progress func(pct int)) error {
	archive, err := download(ctx, info, progress)
	if archive != "" {
		defer os.Remove(archive)
	}
	if err != nil {
		return err
	}
	return swapAndRelaunch(archive)
}

// Download fetches the update's archive to a temp file and verifies its
// digest. The caller removes the file (also returned on some errors).
func Download(ctx context.Context, info *Info, progress func(pct int)) (string, error) {
	return download(ctx, info, progress)
}

// Poller re-checks for updates while the app runs (instant updates).
// On the stable track it sends If-None-Match: GitHub answers an
// unchanged release with 304, which doesn't count against the hourly
// limit for unauthenticated calls, so polling every minute is free.
type Poller struct {
	etag string
	rel  *ghRelease
}

// Check is the package Check, made cheap to repeat.
func (p *Poller) Check(ctx context.Context, current string) (*Info, error) {
	cur := "v" + strings.TrimPrefix(current, "v")
	if !semver.IsValid(cur) {
		return nil, fmt.Errorf("current version %q is not semver", current)
	}
	if semver.Prerelease(cur) != "" {
		return Check(ctx, current)
	}
	// no API call while nothing is newer, and none at all when the release has its
	// .sha256 beside the zip (the API's 60 an hour ran out checking every minute)
	if tag, err := latestTag(ctx); err == nil && semver.IsValid(tag) {
		if semver.Compare(tag, cur) <= 0 {
			return nil, nil
		}
		if info, err := fromDownloads(ctx, tag); err == nil {
			return info, nil
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, releaseAPI, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	if p.etag != "" {
		req.Header.Set("If-None-Match", p.etag)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusNotModified:
	case http.StatusNotFound:
		return nil, nil
	case http.StatusOK:
		var rel ghRelease
		if err := json.NewDecoder(resp.Body).Decode(&rel); err != nil {
			return nil, err
		}
		p.rel, p.etag = &rel, resp.Header.Get("ETag")
	default:
		return nil, fmt.Errorf("release API: %s", resp.Status)
	}
	if p.rel == nil {
		return nil, nil
	}
	suffix, err := assetSuffix()
	if err != nil {
		return nil, err
	}
	return evaluate(p.rel, cur, suffix)
}

func download(ctx context.Context, info *Info, progress func(pct int)) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, info.URL, nil)
	if err != nil {
		return "", err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("download %s: %s", info.Asset, resp.Status)
	}

	f, err := os.CreateTemp("", "neoprojector-update-*")
	if err != nil {
		return "", err
	}
	name := f.Name()

	h := sha256.New()
	total := info.Size
	if total <= 0 {
		total = resp.ContentLength // updates found without the API carry no size
	}
	pw := &progressWriter{total: total, fn: progress}
	if _, err := io.Copy(io.MultiWriter(f, h, pw), resp.Body); err != nil {
		f.Close()
		return name, err
	}
	if err := f.Close(); err != nil {
		return name, err
	}
	if got := hex.EncodeToString(h.Sum(nil)); got != strings.ToLower(info.SHA256) {
		return name, fmt.Errorf("sha256 mismatch for %s: got %s want %s", info.Asset, got, info.SHA256)
	}
	return name, nil
}

type progressWriter struct {
	total   int64
	written int64
	fn      func(pct int)
}

func (w *progressWriter) Write(p []byte) (int, error) {
	w.written += int64(len(p))
	if w.fn != nil && w.total > 0 {
		w.fn(int(w.written * 100 / w.total))
	}
	return len(p), nil
}
