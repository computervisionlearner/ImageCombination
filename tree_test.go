package main

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBrowseTree(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "模型 A", "候选")
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{filepath.Join(root, "ignore.png"), filepath.Join(dir, "图.png")} {
		if err := os.WriteFile(file, []byte("image"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	l := localFiles{host: "127.0.0.1:8123", pick: func(_ context.Context, mode string) (string, error) {
		if mode != "tree" {
			t.Fatal(mode)
		}
		return root, nil
	}}
	request := func(url, data string, status int, dest any) {
		t.Helper()
		r := httptest.NewRequest("POST", "http://"+l.host+"/local/"+url, strings.NewReader(data))
		r.Header.Set("Origin", "http://"+l.host)
		r.Header.Set("X-ImageCombination", "1")
		rr := httptest.NewRecorder()
		l.ServeHTTP(rr, r)
		if rr.Code != status {
			t.Fatalf("%s %q: %d %s", url, data, rr.Code, rr.Body)
		}
		if dest != nil {
			if err := json.Unmarshal(rr.Body.Bytes(), dest); err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, mode := range []string{"pick", "open"} {
		var tree folderTree
		request("tree?mode="+mode, "  \""+root+"\"  ", 200, &tree)
		if tree.Path != root || len(tree.Children) != 1 || tree.Children[0] != "模型 A" || tree.ID == "" {
			t.Fatal(tree)
		}
		request("image?id="+tree.ID+"&index=0", "", 404, nil)
		request("project?id="+tree.ID, "", 404, nil)
		var children folderTree
		request("tree?mode=children&id="+tree.ID, "模型 A", 200, &children)
		if len(children.Children) != 1 || children.Children[0] != "候选" {
			t.Fatal(children)
		}
		request("tree?mode=children&id="+tree.ID, "模型 A/候选", 200, &children)
		if children.Children == nil || len(children.Children) != 0 {
			t.Fatal(children)
		}
		var source directory
		request("tree?mode=source&id="+tree.ID, "模型 A/候选", 200, &source)
		if len(source.Files) != 1 || source.Files[0].Path != "图.png" || source.Output != filepath.Join(root, "模型 A", "combine") {
			t.Fatal(source)
		}
		request("image?id="+source.ID+"&index=0", "", 200, nil)
		for _, child := range []string{"..", "模型 A/../模型 A", "/root", "ignore.png", ".", "missing", "模型 A//候选"} {
			request("tree?mode=source&id="+tree.ID, child, 400, nil)
		}
	}
	request("tree?mode=children&id=missing", "", 404, nil)
	request("tree?mode=open", "relative/path", 400, nil)
	if err := os.Symlink(t.TempDir(), filepath.Join(root, "shortcut")); err == nil {
		if _, err := treeChild(root, "shortcut"); err == nil {
			t.Fatal("followed link")
		}
	}
}
