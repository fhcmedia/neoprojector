package verseai

import "runtime"

// Hardware is what the recommender needs to know about this computer.
type Hardware struct {
	OS       string `json:"os"`
	CPU      string `json:"cpu"`
	Cores    int    `json:"cores"`
	RAMBytes uint64 `json:"ramBytes"`
	GPUs     []GPU  `json:"gpus"`
	// Supported is false off Windows: the feature ships for the church PC only.
	Supported bool `json:"supported"`
}

// GPU is one graphics adapter. Integrated GPUs (shared memory, a few
// hundred MB reported) are kept so the screen can show them, but the
// recommender only counts discrete cards.
type GPU struct {
	Name      string `json:"name"`
	Vendor    string `json:"vendor"`
	VRAMBytes uint64 `json:"vramBytes"`
	Discrete  bool   `json:"discrete"`
}

// BestGPU returns the discrete GPU with the most video memory, or nil.
func (h Hardware) BestGPU() *GPU {
	var best *GPU
	for i := range h.GPUs {
		g := &h.GPUs[i]
		if g.Discrete && (best == nil || g.VRAMBytes > best.VRAMBytes) {
			best = g
		}
	}
	return best
}

func detect() Hardware {
	h := detectPlatform()
	h.OS = runtime.GOOS
	if h.Cores == 0 {
		h.Cores = runtime.NumCPU()
	}
	return h
}

// vendorOf maps an adapter name to the Vulkan-capable vendors we support.
func vendorOf(name string) string {
	switch {
	case containsFold(name, "nvidia", "geforce", "quadro", "rtx"):
		return "nvidia"
	case containsFold(name, "amd", "radeon"):
		return "amd"
	case containsFold(name, "intel", "arc"):
		return "intel"
	}
	return "other"
}
