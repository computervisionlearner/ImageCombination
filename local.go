package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
)

// Only the OS picker supplies paths. The editor receives opaque directory IDs
// and can request images by index, never by a client-supplied filesystem path.
type localFiles struct {
	host string
	pick func(context.Context, string) (string, error)
	dirs sync.Map
}

type fileEntry struct {
	Path string `json:"path"`
	Size int64  `json:"size"`
}
type directory struct {
	ID     string      `json:"id"`
	Name   string      `json:"name"`
	Output string      `json:"output"`
	Files  []fileEntry `json:"files,omitempty"`
	root   string
}

func pickDirectory(ctx context.Context, mode string) (string, error) {
	titles := map[string]string{"source": "Select model image folder", "output": "Select PNG output folder", "parent": "Select the parent folder of A (combine will be created here)"}
	title := titles[mode]
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.CommandContext(ctx, "/usr/bin/osascript", "-e", `try
tell current application to activate
return POSIX path of (choose folder with prompt "`+title+`")
on error number -128
return ""
end try`)
	case "windows":
		cmd = exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-STA", "-NonInteractive", "-Command", `
$ErrorActionPreference='Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = '`+title+`'
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
try {
  if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::Write($dialog.SelectedPath)
  }
} finally { $dialog.Dispose(); $owner.Dispose() }`)
	default:
		return "", errors.New("unsupported platform")
	}
	raw, err := cmd.Output()
	return strings.TrimRight(string(raw), "\r\n"), err
}

func indexFolder(path, mode string) (directory, error) {
	path = filepath.Clean(path)
	d := directory{ID: rand.Text(), Name: filepath.Base(path), root: path, Output: path}
	if mode == "parent" {
		d.Output = filepath.Join(path, "combine")
	}
	if mode != "source" {
		return d, nil
	}
	d.Output = filepath.Join(filepath.Dir(path), "combine")
	err := filepath.WalkDir(path, func(full string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !entry.Type().IsRegular() {
			return nil
		}
		switch strings.ToLower(filepath.Ext(entry.Name())) {
		case ".jpg", ".jpeg", ".png", ".webp", ".bmp", ".avif":
			info, err := entry.Info()
			if err != nil {
				return err
			}
			rel, err := filepath.Rel(path, full)
			if err != nil {
				return err
			}
			d.Files = append(d.Files, fileEntry{filepath.ToSlash(rel), info.Size()})
		}
		return nil
	})
	return d, err
}

func (l *localFiles) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if r.Host != l.host || r.Method != "POST" || r.Header.Get("Origin") != "http://"+l.host || r.Header.Get("X-ImageCombination") != "1" {
		http.Error(w, "Forbidden", 403)
		return
	}
	q := r.URL.Query()
	w.Header().Set("Content-Type", "application/json")
	if r.URL.Path == "/local/pick" {
		mode := q.Get("mode")
		if mode != "source" && mode != "output" && mode != "parent" {
			http.Error(w, "目录类型无效", 400)
			return
		}
		path, err := l.pick(r.Context(), mode)
		if err != nil {
			http.Error(w, "无法启动系统文件夹选择器", 500)
			return
		}
		if path == "" {
			io.WriteString(w, "null")
			return
		}
		d, err := indexFolder(path, mode)
		if err != nil {
			http.Error(w, "无法读取目录，请检查访问权限", 400)
			return
		}
		l.dirs.Store(d.ID, d)
		json.NewEncoder(w).Encode(d)
		return
	}
	value, ok := l.dirs.Load(q.Get("id"))
	if !ok {
		http.Error(w, "目录已失效，请重新选择", 404)
		return
	}
	d := value.(directory)
	switch r.URL.Path {
	case "/local/image":
		i, err := strconv.Atoi(q.Get("index"))
		if err != nil || i < 0 || i >= len(d.Files) {
			http.Error(w, "图片索引无效", 400)
			return
		}
		file, err := os.OpenInRoot(d.root, filepath.FromSlash(d.Files[i].Path))
		if err != nil {
			http.Error(w, "无法读取图片", 404)
			return
		}
		defer file.Close()
		w.Header().Set("Content-Type", "application/octet-stream")
		io.Copy(w, file)
	case "/local/save":
		path, err := savePNG(d.Output, q.Get("name"), http.MaxBytesReader(w, r.Body, 1<<30))
		if err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		json.NewEncoder(w).Encode(map[string]string{"path": path})
	default:
		http.NotFound(w, r)
	}
}

// Exclusive creation keeps earlier iterations, including when two tabs save
// simultaneously. A partial write is removed before reporting failure.
func savePNG(dir, name string, body io.Reader) (string, error) {
	if !filepath.IsLocal(name) || filepath.Base(name) != name || strings.ContainsAny(name, "/\\:*?\"<>|\x00\r\n") || !strings.HasSuffix(name, ".png") || len(name) <= 4 {
		return "", errors.New("请使用有效的 PNG 文件名，不要包含路径")
	}
	reader := bufio.NewReader(body)
	header, err := reader.Peek(8)
	if err != nil || !bytes.Equal(header, []byte("\x89PNG\r\n\x1a\n")) {
		return "", errors.New("无效的 PNG 数据")
	}
	if err := os.Mkdir(dir, 0755); err != nil && !errors.Is(err, fs.ErrExist) {
		return "", err
	}
	st, err := os.Lstat(dir)
	if err != nil || !st.IsDir() {
		return "", errors.New("输出位置必须是实际目录")
	}
	for i := 0; i < 10000; i++ {
		candidate := name
		if i > 0 {
			candidate = fmt.Sprintf("%s_%d.png", strings.TrimSuffix(name, ".png"), i)
		}
		path := filepath.Join(dir, candidate)
		f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
		if errors.Is(err, fs.ErrExist) {
			continue
		}
		if err != nil {
			return "", err
		}
		_, writeErr := io.Copy(f, reader)
		if err := errors.Join(writeErr, f.Close()); err != nil {
			os.Remove(path)
			return "", err
		}
		return path, nil
	}
	return "", errors.New("同名文件过多，请另选文件名")
}
