package main

import (
	"net/http/httptest"
	"testing"
)

func TestEditor(t *testing.T) {
	for _, tc := range []struct {
		method, path string
		status       int
	}{
		{"GET", "/", 200}, {"GET", "/app.js", 200}, {"GET", "/filters.wasm", 200}, {"POST", "/", 405}, {"GET", "/main.go", 404},
	} {
		rr := httptest.NewRecorder()
		editor().ServeHTTP(rr, httptest.NewRequest(tc.method, tc.path, nil))
		if rr.Code != tc.status {
			t.Errorf("%s %s got %d", tc.method, tc.path, rr.Code)
		}
	}
}
