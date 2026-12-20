//go:build !windows

package presentations

import (
	"context"
	"errors"
	"os/exec"
)

// powerPointToPDF: PowerPoint automation is Windows-only.
func powerPointToPDF(context.Context, string, string) error {
	return errors.New("not available on this platform")
}

// msiAdminInstall: MSI unpacking is Windows-only (never called elsewhere).
func msiAdminInstall(ctx context.Context, msi, target string) *exec.Cmd {
	return exec.CommandContext(ctx, "msiexec.exe", "/a", msi, "/qn", "TARGETDIR="+target)
}
