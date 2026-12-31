//go:build !windows

package main

import (
	"context"
	"errors"
	"os/exec"
	"runtime"
	"strings"
)

func pickDirectory(ctx context.Context, mode string) (string, error) {
	titles := map[string]string{"tree": "Choose root folder", "source": "Select model image folder", "output": "Select PNG output folder", "parent": "Select the parent folder of A (combine will be created here)"}
	title := titles[mode]
	var cmd *exec.Cmd
	if runtime.GOOS != "darwin" {
		return "", errors.New("unsupported platform")
	}
	cmd = exec.CommandContext(ctx, "/usr/bin/osascript", "-e", `try
tell current application to activate
return POSIX path of (choose folder with prompt "`+title+`")
on error number -128
return ""
end try`)
	raw, err := cmd.Output()
	return strings.TrimRight(string(raw), "\r\n"), err
}
