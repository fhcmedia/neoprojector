//go:build !windows

package verseai

import "os/exec"

func background(*exec.Cmd)    {}
func lowerPriority(*exec.Cmd) {}
