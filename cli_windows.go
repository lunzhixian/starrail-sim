//go:build windows

package main

import (
	"bufio"
	"fmt"
	"os"
	"syscall"
)

var (
	kernel32           = syscall.NewLazyDLL("kernel32.dll")
	procSetConsoleCP   = kernel32.NewProc("SetConsoleCP")
	procSetConsoleMode = kernel32.NewProc("SetConsoleOutputCP")
)

func init() {
	// 让 Windows 控制台按 UTF-8 显示中文
	procSetConsoleCP.Call(65001)
	procSetConsoleMode.Call(65001)
}

// waitOnExit：双击 exe 或直接运行无参数时，避免窗口一闪而过
func waitOnExit() {
	fmt.Print("\n按回车键退出 ...")
	_, _ = bufio.NewReader(os.Stdin).ReadString('\n')
}
