package main

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

type folderTree struct {
	ID       string   `json:"id"`
	Path     string   `json:"path"`
	Name     string   `json:"name"`
	Children []string `json:"children"`
}

// Root selection is the only tree operation accepting absolute paths.
// Subsequent requests specify a relative child of this session's root.
func rootPath(input string) (string, error) {
	path := strings.TrimSpace(input)
	if len(path) >= 2 && (path[0] == '"' || path[0] == 39) && path[0] == path[len(path)-1] {
		path = path[1 : len(path)-1]
	}
	path = filepath.FromSlash(path)
	if runtime.GOOS == "windows" && (strings.HasPrefix(path, `\\.\`) || strings.HasPrefix(path, `\\?\`) || (strings.HasPrefix(path, `\\`) && !strings.Contains(strings.Trim(path, `\`), `\`))) {
		return "", errors.New("请使用盘符或完整的 UNC 共享目录")
	}
	if !filepath.IsAbs(path) || strings.ContainsAny(path, "\x00\r\n") {
		return "", errors.New("请粘贴完整的绝对目录路径")
	}
	return filepath.Clean(path), nil
}

func treeChild(root, relative string) (string, error) {
	if relative == "" {
		return root, nil
	}
	rel, err := filepath.Localize(relative)
	if err != nil || rel == "." {
		return "", errors.New("子目录路径无效")
	}
	path := root
	for _, part := range strings.Split(rel, string(filepath.Separator)) {
		path = filepath.Join(path, part)
		info, err := os.Lstat(path)
		if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return "", errors.New("目录不可用，请刷新或检查访问权限")
		}
	}
	return path, nil
}

func (l *localFiles) tree(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	mode := q.Get("mode")
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 128<<10))
	if err != nil {
		http.Error(w, "路径过长", 400)
		return
	}
	input := string(data)
	id := q.Get("id")
	var path string
	switch mode {
	case "open", "pick":
		if mode == "pick" {
			input, err = l.pick(r.Context(), "tree")
			if err != nil {
				http.Error(w, "无法打开文件夹选择器", 500)
				return
			}
			if input == "" {
				io.WriteString(w, "null")
				return
			}
		}
		path, err = rootPath(input)
		id = rand.Text()
	case "children", "source":
		root, ok := l.roots.Load(id)
		if !ok {
			http.Error(w, "根目录已失效，请重新打开", 404)
			return
		}
		path, err = treeChild(root.(string), input)
	default:
		http.Error(w, "目录操作无效", 400)
		return
	}
	if err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	if mode == "source" {
		d, err := indexFolder(path, "source")
		if err != nil {
			http.Error(w, "无法添加目录，请检查网络和访问权限", 400)
			return
		}
		l.dirs.Store(d.ID, d)
		json.NewEncoder(w).Encode(d)
		return
	}
	entries, err := os.ReadDir(path)
	if err != nil {
		http.Error(w, "无法展开目录，请检查路径、连接和读取权限", 400)
		return
	}
	children := make([]string, 0)
	for _, entry := range entries {
		if entry.IsDir() && entry.Type()&os.ModeSymlink == 0 {
			children = append(children, entry.Name())
		}
	}
	if mode != "children" {
		l.roots.Store(id, path)
	}
	json.NewEncoder(w).Encode(folderTree{ID: id, Name: describeFolder(path, "source").Name, Path: path, Children: children})
}
