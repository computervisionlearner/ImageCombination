// ImageCombination serves the embedded editor on loopback only.
package main

import (
	"embed"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os/exec"
	"runtime"
	"strings"
	"time"
)

//go:embed web
var assets embed.FS

func editor() http.Handler {
	root, err := fs.Sub(assets, "web")
	if err != nil {
		panic(err)
	}
	files := http.FileServer(http.FS(root))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'")
		w.Header().Set("Cache-Control", "no-store")
		if r.Method != "GET" && r.Method != "HEAD" {
			http.Error(w, "Read only", 405)
			return
		}
		if r.URL.Path == "/" || r.URL.Path == "/index.html" {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
		}
		if strings.HasSuffix(r.URL.Path, ".js") {
			w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		}
		files.ServeHTTP(w, r)
	})
}

func openBrowser(url string) error {
	switch runtime.GOOS {
	case "windows":
		return exec.Command("rundll32.exe", "url.dll,FileProtocolHandler", url).Run()
	case "darwin":
		return exec.Command("open", url).Run()
	default:
		return exec.Command("xdg-open", url).Run()
	}
}

func application(host string) http.Handler {
	mux := http.NewServeMux()
	if runtime.GOOS == "darwin" || runtime.GOOS == "windows" {
		mux.Handle("/local/", &localFiles{host: host, pick: pickDirectory})
	}
	mux.Handle("/", editor())
	return mux
}

func main() {
	manual := flag.Bool("no-browser", false, "print the local URL without opening a browser")
	flag.Parse()
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		log.Fatal(err)
	}
	url := "http://" + l.Addr().String() + "/"
	if runtime.GOOS == "windows" || runtime.GOOS == "darwin" {
		url += "?desktop=1"
	}
	fmt.Printf("ImageCombination  %s\nKeep this window open. Press Ctrl+C to exit.\n", url)
	if !*manual {
		go func() {
			if err := openBrowser(url); err != nil {
				log.Print(err)
			}
		}()
	}
	server := http.Server{Handler: application(l.Addr().String()), ReadHeaderTimeout: 5 * time.Second}
	log.Fatal(server.Serve(l))
}
