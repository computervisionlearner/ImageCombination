package main

import (
	"context"
	"fmt"
	"runtime"
	"syscall"
	"unsafe"
)

// Windows Shell's folder mode has an Explorer address bar and resolves
// Network Locations to filesystem paths under the launching user's session.
// COM slots below follow the Windows SDK ShObjIdl_core.h interface layout.
type shellDialog struct {
	vtbl *struct {
		queryInterface, addRef, release                                                       uintptr
		show                                                                                  uintptr
		setFileTypes, setFileTypeIndex, getFileTypeIndex, advise, unadvise                    uintptr
		setOptions, getOptions                                                                uintptr
		setDefaultFolder, setFolder, getFolder, getCurrentSelection, setFileName, getFileName uintptr
		setTitle, setOKButtonLabel, setFileNameLabel, getResult                               uintptr
	}
}
type shellItem struct {
	vtbl *struct {
		queryInterface, addRef, release, bindToHandler, getParent, getDisplayName uintptr
	}
}

func shellError(operation string, hr uintptr) error {
	return fmt.Errorf("%s (HRESULT 0x%08X)", operation, uint32(hr))
}

func pickDirectory(ctx context.Context, mode string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	ole := syscall.NewLazyDLL("ole32.dll")
	const apartmentThreaded = 2
	hr, _, _ := ole.NewProc("CoInitializeEx").Call(0, apartmentThreaded)
	if int32(hr) < 0 {
		return "", shellError("CoInitializeEx", hr)
	}
	defer ole.NewProc("CoUninitialize").Call()

	clsid := syscall.GUID{Data1: 0xdc1c5a9c, Data2: 0xe88a, Data3: 0x4dde, Data4: [8]byte{0xa5, 0xa1, 0x60, 0xf8, 0x2a, 0x20, 0xae, 0xf7}}
	iid := syscall.GUID{Data1: 0xd57c7288, Data2: 0xd4ad, Data3: 0x4768, Data4: [8]byte{0xbe, 0x02, 0x9d, 0x96, 0x95, 0x32, 0xd9, 0x60}}
	var dialog *shellDialog
	const inprocServer = 1
	hr, _, _ = ole.NewProc("CoCreateInstance").Call(uintptr(unsafe.Pointer(&clsid)), 0, inprocServer, uintptr(unsafe.Pointer(&iid)), uintptr(unsafe.Pointer(&dialog)))
	if int32(hr) < 0 {
		return "", shellError("FileOpenDialog", hr)
	}
	self := uintptr(unsafe.Pointer(dialog))
	defer syscall.SyscallN(dialog.vtbl.release, self)
	var flags uint32
	hr, _, _ = syscall.SyscallN(dialog.vtbl.getOptions, self, uintptr(unsafe.Pointer(&flags)))
	if int32(hr) < 0 {
		return "", shellError("GetOptions", hr)
	}
	const noChangeDir, pickFolders, forceFilesystem, pathMustExist = 0x8, 0x20, 0x40, 0x800
	flags |= noChangeDir | pickFolders | forceFilesystem | pathMustExist
	hr, _, _ = syscall.SyscallN(dialog.vtbl.setOptions, self, uintptr(flags))
	if int32(hr) < 0 {
		return "", shellError("SetOptions", hr)
	}
	title := map[string]string{"tree": "选择根目录", "source": "选择图像文件夹", "output": "选择 PNG 保存目录", "parent": "选择 A 所在的上一级目录"}[mode]
	text, err := syscall.UTF16PtrFromString(title + `  ·  可在地址栏输入 \\服务器\共享名 或 Z:\`)
	if err != nil {
		return "", err
	}
	hr, _, _ = syscall.SyscallN(dialog.vtbl.setTitle, self, uintptr(unsafe.Pointer(text)))
	if int32(hr) < 0 {
		return "", shellError("SetTitle", hr)
	}
	hr, _, _ = syscall.SyscallN(dialog.vtbl.show, self, 0)
	const cancelled = 0x800704c7
	if uint32(hr) == cancelled {
		return "", nil
	}
	if int32(hr) < 0 {
		return "", shellError("Show", hr)
	}
	var item *shellItem
	hr, _, _ = syscall.SyscallN(dialog.vtbl.getResult, self, uintptr(unsafe.Pointer(&item)))
	if int32(hr) < 0 {
		return "", shellError("GetResult", hr)
	}
	defer syscall.SyscallN(item.vtbl.release, uintptr(unsafe.Pointer(item)))
	const filesystemPath = 0x80058000 // SIGDN_FILESYSPATH
	var path *uint16
	hr, _, _ = syscall.SyscallN(item.vtbl.getDisplayName, uintptr(unsafe.Pointer(item)), filesystemPath, uintptr(unsafe.Pointer(&path)))
	if int32(hr) < 0 {
		return "", shellError("GetDisplayName", hr)
	}
	defer ole.NewProc("CoTaskMemFree").Call(uintptr(unsafe.Pointer(path)))
	n, _, _ := syscall.NewLazyDLL("kernel32.dll").NewProc("lstrlenW").Call(uintptr(unsafe.Pointer(path)))
	return syscall.UTF16ToString(unsafe.Slice(path, n)), ctx.Err()
}
