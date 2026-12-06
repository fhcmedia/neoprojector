package updates

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestFromDownloads(t *testing.T) {
	sum := strings.Repeat("ab", 32)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/v0.1.70/neoprojector-0.1.70"+mustSuffix(t)+".sha256") {
			w.Write([]byte(sum + "\n"))
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()
	old := downloadBase
	downloadBase = srv.URL + "/"
	defer func() { downloadBase = old }()

	info, err := fromDownloads(context.Background(), "v0.1.70")
	if err != nil || info.SHA256 != sum || info.Version != "0.1.70" || !strings.HasSuffix(info.URL, "/v0.1.70/neoprojector-0.1.70"+mustSuffix(t)) {
		t.Fatalf("%+v %v", info, err)
	}
	if _, err := fromDownloads(context.Background(), "v0.1.69"); err == nil {
		t.Fatal("a release without its .sha256 must fall back to the API")
	}
}

func mustSuffix(t *testing.T) string {
	s, err := assetSuffix()
	if err != nil {
		t.Skip(err)
	}
	return s
}
