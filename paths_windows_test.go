package main

import (
	"bytes"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

// Pure Windows filepath tests, no contact with these example hosts.
func TestWindowsPaths(t *testing.T) {
	for _, tc := range []struct{ path, name, output string }{
		{`\\192.0.2.1\photos\模型 A`, "模型 A", `\\192.0.2.1\photos\combine`},
		{`\\nas\共享\output\base\`, "base", `\\nas\共享\output\combine`},
		{`\\nas\共享`, "共享", `\\nas\共享\combine`},
		{`\\nas\共享\`, "共享", `\\nas\共享\combine`},
		{`Z:\数据\base`, "base", `Z:\数据\combine`},
		{`Z:\`, "Z:", `Z:\combine`},
	} {
		got, err := rootPath("\"" + tc.path + "\"")
		if err != nil || got != filepath.Clean(tc.path) {
			t.Errorf("pasted %q: %q %v", tc.path, got, err)
		}
		d := describeFolder(tc.path, "source")
		if d.Name != tc.name || d.Output != tc.output {
			t.Errorf("%q: got %q %q", tc.path, d.Name, d.Output)
		}
		if describeFolder(tc.path, "output").Output != filepath.Clean(tc.path) {
			t.Errorf("changed output %q", tc.path)
		}
	}
}

// Optional round trip inside a dedicated temporary directory on a real mount.
// Set IC_TEST_SHARE to a writable UNC share or mapped drive directory.
func TestWindowsShare(t *testing.T) {
	base := os.Getenv("IC_TEST_SHARE")
	if base == "" {
		t.Skip("no share selected")
	}
	temp, err := os.MkdirTemp(base, "ImageCombination-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(temp)
	src := filepath.Join(temp, "模型 A")
	if err = os.Mkdir(src, 0755); err != nil {
		t.Fatal(err)
	}
	data := []byte("\x89PNG\r\n\x1a\n")
	if err = os.WriteFile(filepath.Join(src, "中文文件.png"), data, 0600); err != nil {
		t.Fatal(err)
	}
	d, err := indexFolder(src, "source")
	if err != nil || len(d.Files) != 1 {
		t.Fatal(d, err)
	}
	l := localFiles{host: "127.0.0.1:8123"}
	l.dirs.Store(d.ID, d)
	r := httptest.NewRequest("POST", "http://"+l.host+"/local/image?id="+d.ID+"&index=0", nil)
	r.Header.Set("Origin", "http://"+l.host)
	r.Header.Set("X-ImageCombination", "1")
	rr := httptest.NewRecorder()
	l.ServeHTTP(rr, r)
	if rr.Code != 200 || !bytes.Equal(rr.Body.Bytes(), data) {
		t.Fatal(rr.Code, rr.Body.String())
	}
	out, err := savePNG(d.Output, "中文文件.png", rr.Body)
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(out)
	if err != nil || !bytes.Equal(got, data) {
		t.Fatal(out, err)
	}
}
