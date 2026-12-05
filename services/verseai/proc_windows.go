//go:build windows

package verseai

import (
	"os/exec"
	"syscall"

	"golang.org/x/sys/windows"
)

// background: no console window flashing up over the projector.
func background(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
}

// lowerPriority: when the CPU is busy, projection and the operator's clicks go first.
func lowerPriority(cmd *exec.Cmd) {
	h, err := windows.OpenProcess(windows.PROCESS_SET_INFORMATION, false, uint32(cmd.Process.Pid))
	if err != nil {
		return
	}
	defer windows.CloseHandle(h)
	windows.SetPriorityClass(h, windows.BELOW_NORMAL_PRIORITY_CLASS)
}
