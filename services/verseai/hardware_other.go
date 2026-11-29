//go:build !windows

package verseai

// The verse finder is Windows-only for now: elsewhere the settings
// section is hidden and nothing is detected or downloaded.
func detectPlatform() Hardware { return Hardware{Supported: false} }
