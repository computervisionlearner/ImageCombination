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
	"path/filepath"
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
	ID      string      `json:"id"`
	Name    string      `json:"name"`
	Output  string      `json:"output"`
	Files   []fileEntry `json:"files,omitempty"`
	Skipped int         `json:"skipped,omitempty"`
	root    string
}

// Preserve the volume component for both drive roots and UNC share roots.
// At a volume root the nearest writable combine location is inside the root.
func describeFolder(path, mode string) directory {
	path = filepath.Clean(path)
	vol := filepath.VolumeName(path)
	name := filepath.Base(path)
	root := vol != "" && strings.TrimRight(path[len(vol):], string(filepath.Separator)) == ""
	if root {
		name = vol[strings.LastIndex(vol, string(filepath.Separator))+1:]
	}
	d := directory{ID: rand.Text(), Name: name, root: path, Output: path}
	if mode == "parent" || (mode == "source" && root) {
		d.Output = filepath.Join(path, "combine")
	} else if mode == "source" {
		d.Output = filepath.Join(filepath.Dir(path), "combine")
	}
	return d
}

func indexFolder(path, mode string) (directory, error) {
	d := describeFolder(path, mode)
	path = d.root
	if mode != "source" {
		return d, nil
	}
	err := filepath.WalkDir(path, func(full string, entry fs.DirEntry, err error) error {
		if err != nil {
			// Shares may contain subfolders with separate access controls.
			if full != path && (errors.Is(err, fs.ErrPermission) || errors.Is(err, fs.ErrNotExist)) {
				d.Skipped++
				if entry != nil && entry.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
			return err
		}
		if entry.IsDir() && full != path && full == d.Output {
			return filepath.SkipDir
		}
		if !entry.Type().IsRegular() {
			return nil
		}
		switch strings.ToLower(filepath.Ext(entry.Name())) {
		case ".jpg", ".jpeg", ".png", ".webp", ".bmp", ".avif":
			info, err := entry.Info()
			if err != nil {
				if errors.Is(err, fs.ErrPermission) || errors.Is(err, fs.ErrNotExist) {
					d.Skipped++
					return nil
				}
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
			http.Error(w, "无法读取目录，请在资源管理器中检查共享连接和访问权限", 400)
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
			http.Error(w, "无法读取图片，请检查路径、网络连接和权限", 404)
			return
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil || !info.Mode().IsRegular() {
			http.Error(w, "图片不可用", 400)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
		if _, err := io.Copy(w, file); err != nil {
			panic(http.ErrAbortHandler)
		}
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
	st, err := os.Lstat(dir)
	if errors.Is(err, fs.ErrNotExist) {
		if err := os.Mkdir(dir, 0755); err != nil && !errors.Is(err, fs.ErrExist) {
			return "", err
		}
		st, err = os.Lstat(dir)
	}
	if err != nil {
		return "", err
	}
	if !st.IsDir() {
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
