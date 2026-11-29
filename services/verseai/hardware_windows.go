//go:build windows

package verseai

import (
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const displayClass = `SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}`

func detectPlatform() Hardware {
	h := Hardware{Supported: true, RAMBytes: totalRAM()}
	if k, err := registry.OpenKey(registry.LOCAL_MACHINE, `HARDWARE\DESCRIPTION\System\CentralProcessor\0`, registry.QUERY_VALUE); err == nil {
		h.CPU, _, _ = k.GetStringValue("ProcessorNameString")
		h.CPU = strings.TrimSpace(h.CPU)
		k.Close()
	}
	h.GPUs = gpus()
	return h
}

// memoryStatusEx mirrors MEMORYSTATUSEX.
type memoryStatusEx struct {
	Length               uint32
	MemoryLoad           uint32
	TotalPhys            uint64
	AvailPhys            uint64
	TotalPageFile        uint64
	AvailPageFile        uint64
	TotalVirtual         uint64
	AvailVirtual         uint64
	AvailExtendedVirtual uint64
}

func totalRAM() uint64 {
	m := memoryStatusEx{}
	m.Length = uint32(unsafe.Sizeof(m))
	proc := windows.NewLazySystemDLL("kernel32.dll").NewProc("GlobalMemoryStatusEx")
	if r, _, _ := proc.Call(uintptr(unsafe.Pointer(&m))); r == 0 {
		return 0
	}
	return m.TotalPhys
}

// gpus reads the display adapters from the registry. WMI's AdapterRAM
// is a 32-bit field that caps at 4 GB, so the 64-bit
// HardwareInformation.qwMemorySize value is preferred.
func gpus() []GPU {
	root, err := registry.OpenKey(registry.LOCAL_MACHINE, displayClass, registry.ENUMERATE_SUB_KEYS)
	if err != nil {
		return nil
	}
	defer root.Close()
	names, _ := root.ReadSubKeyNames(-1)
	var out []GPU
	for _, n := range names {
		if len(n) != 4 { // 0000, 0001 ... (skips "Properties")
			continue
		}
		k, err := registry.OpenKey(root, n, registry.QUERY_VALUE)
		if err != nil {
			continue
		}
		name, _, _ := k.GetStringValue("DriverDesc")
		vram := qword(k, "HardwareInformation.qwMemorySize")
		if vram == 0 {
			vram = qword(k, "HardwareInformation.MemorySize")
		}
		k.Close()
		if name == "" || containsFold(name, "basic display", "remote display", "virtual") {
			continue
		}
		g := GPU{Name: name, Vendor: vendorOf(name), VRAMBytes: vram}
		// iGPUs report a small carve-out (the 7900X3D's shows ~486 MB)
		g.Discrete = vram >= 2<<30 && g.Vendor != "other"
		out = append(out, g)
	}
	return out
}

func qword(k registry.Key, name string) uint64 {
	if v, _, err := k.GetIntegerValue(name); err == nil {
		return v
	}
	if b, _, err := k.GetBinaryValue(name); err == nil {
		var v uint64
		for i := len(b) - 1; i >= 0; i-- {
			v = v<<8 | uint64(b[i])
		}
		return v
	}
	return 0
}
