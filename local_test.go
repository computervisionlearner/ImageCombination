package main

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestDirectoryAndOutput(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "候选 A")
	if err := os.MkdirAll(filepath.Join(src, "细节"), 0755); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"1.png", "细节/2.JPG", "notes.txt"} {
		if err := os.WriteFile(filepath.Join(src, path), []byte("content"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	d, err := indexFolder(src, "source")
	if err != nil || len(d.Files) != 2 || d.Output != filepath.Join(root, "combine") {
		t.Fatal(d, err)
	}
	for _, name := range []string{"../unsafe.png", "a/b.png", "bad.exe", "c:\\test.png"} {
		if _, err := savePNG(d.Output, name, bytes.NewReader([]byte("\x89PNG\r\n\x1a\n"))); err == nil {
			t.Fatal(name)
		}
	}
	for _, want := range []string{"图.png", "图_1.png"} {
		path, err := savePNG(d.Output, "图.png", bytes.NewReader([]byte("\x89PNG\r\n\x1a\n")))
		if err != nil || filepath.Base(path) != want {
			t.Fatal(path, err)
		}
	}
	if _, err := savePNG(d.Output, "bad.png", bytes.NewReader([]byte("other"))); err == nil {
		t.Fatal("bad signature")
	}
	l := localFiles{host: "127.0.0.1:8123"}
	l.dirs.Store(d.ID, d)
	for _, tc := range []struct {
		origin, index string
		status        int
	}{
		{"http://example.org", "0", 403}, {"http://" + l.host, "-1", 400}, {"http://" + l.host, "0", 200},
	} {
		r := httptest.NewRequest("POST", "http://"+l.host+"/local/image?id="+d.ID+"&index="+tc.index, nil)
		r.Header.Set("Origin", tc.origin)
		r.Header.Set("X-ImageCombination", "1")
		rr := httptest.NewRecorder()
		l.ServeHTTP(rr, r)
		if rr.Code != tc.status {
			t.Fatal(rr.Code)
		}
	}
}

// Only in the test binary: substitute the system folder dialog, while using
// real HTTP, UI, local files and writes in the Playwright temporary directory.
func TestBrowserLauncher(t *testing.T) {
	root := os.Getenv("IC_TEST_DIR")
	if root == "" {
		t.Skip("invoked by tests/browser.cjs")
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	host := listener.Addr().String()
	picks := make(chan string, 3)
	for _, name := range []string{"modelA", "modelB", "combine"} {
		picks <- name
	}
	close(picks)
	handler := &localFiles{host: host, pick: func(_ context.Context, mode string) (string, error) {
		if mode == "parent" {
			return root, nil
		}
		if mode == "output" {
			return filepath.Join(root, "自定义"), nil
		}
		name, ok := <-picks
		if !ok {
			return "", io.EOF
		}
		return filepath.Join(root, name), nil
	}}
	mux := http.NewServeMux()
	mux.Handle("/local/", handler)
	mux.Handle("/", editor())
	fmt.Printf("http://%s/?desktop=1\n", host)
	t.Fatal(http.Serve(listener, mux))
}

func TestCombineCanBeReimported(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "combine")
	if _, err := savePNG(dir, "导出.png", bytes.NewReader([]byte("\x89PNG\r\n\x1a\n"))); err != nil {
		t.Fatal(err)
	}
	d, err := indexFolder(dir, "source")
	if err != nil || len(d.Files) != 1 || d.Files[0].Path != "导出.png" {
		t.Fatal(d, err)
	}
}

func TestProjectCollisionsAndRollback(t *testing.T) {
	root := t.TempDir()
	dir := describeFolder(filepath.Join(root, "base"), "source")
	if dir.Mask != filepath.Join(root, "mask") {
		t.Fatal(dir)
	}
	if err := os.Mkdir(dir.Mask, 0755); err != nil {
		t.Fatal(err)
	}
	original := filepath.Join(dir.Mask, "图.json")
	if err := os.WriteFile(original, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	record := "{}"
	next := func(kind string) (io.Reader, error) {
		if kind == "record" {
			return bytes.NewBufferString(record), nil
		}
		return bytes.NewBufferString("\x89PNG\r\n\x1a\n"), nil
	}
	paths, err := saveSet(dir.Output, dir.Mask, "图.png", next)
	if err != nil {
		t.Fatal(err)
	}
	for key, path := range paths {
		suffix := ".png"
		if key == "record" {
			suffix = ".json"
		}
		if filepath.Base(path) != "图_1"+suffix {
			t.Error(path)
		}
		if _, err := os.Stat(path); err != nil {
			t.Error(err)
		}
	}
	record = "not JSON"
	if _, err := saveSet(dir.Output, dir.Mask, "图.png", next); err == nil {
		t.Fatal("accepted invalid record")
	}
	for path, want := range map[string]int{dir.Output: 1, dir.Mask: 3} {
		got, err := os.ReadDir(path)
		if err != nil || len(got) != want {
			t.Fatal(path, got, err)
		}
	}
	if got, err := os.ReadFile(original); err != nil || string(got) != "keep" {
		t.Fatal("overwritten record")
	}
}

func TestCustomOutputReimport(t *testing.T) {
	d := describeFolder(t.TempDir(), "output")
	if _, err := saveSet(d.Output, d.Mask, "图.png", func(kind string) (io.Reader, error) {
		if kind == "record" {
			return bytes.NewBufferString("{}"), nil
		}
		return bytes.NewBufferString("\x89PNG\r\n\x1a\n"), nil
	}); err != nil {
		t.Fatal(err)
	}
	group, err := indexFolder(d.Output, "source")
	if err != nil || len(group.Files) != 1 || group.Files[0].Path != "图.png" {
		t.Fatal(group, err)
	}
}
