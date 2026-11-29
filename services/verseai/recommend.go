package verseai

import "fmt"

// Tier is how much AI this computer can run without slowing projection.
type Tier string

const (
	TierFull   Tier = "full"
	TierMedium Tier = "medium"
	TierLight  Tier = "light"
)

// Recommendation is the model set picked for this computer.
type Recommendation struct {
	Tier    Tier     `json:"tier"`
	Speech  string   `json:"speech"`
	Embed   string   `json:"embed"`
	LLM     string   `json:"llm"` // "" = no reasoning model; the parser and matcher still work
	Engine  string   `json:"engine"`
	OnGPU   bool     `json:"onGpu"`
	Reasons []string `json:"reasons"`
}

const (
	gib = uint64(1) << 30
	// Projection renders on the same GPU: this much video memory is never planned for AI.
	projectionReserve = 2 * gib
)

// Recommend picks models that fit, leaving room for NeoProjector's own
// output windows. The click-to-run benchmark confirms the speed later.
func Recommend(h Hardware) Recommendation {
	gpu := h.BestGPU()
	ram := h.RAMBytes
	var budget uint64
	if gpu != nil && gpu.VRAMBytes > projectionReserve {
		budget = gpu.VRAMBytes - projectionReserve
	}
	r := Recommendation{}
	switch {
	case gpu != nil && budget >= 5*gib && ram >= 12*gib:
		r = Recommendation{Tier: TierFull, Speech: "whisper-turbo", Embed: "embed-bge-m3", LLM: "qwen3-4b", Engine: "engine-llama-vulkan", OnGPU: true}
	case gpu != nil && budget >= 2*gib && ram >= 8*gib:
		r = Recommendation{Tier: TierMedium, Speech: "whisper-small", Embed: "embed-e5-small", LLM: "qwen3-1.7b", Engine: "engine-llama-vulkan", OnGPU: true}
	default:
		r = Recommendation{Tier: TierLight, Speech: "whisper-base", Embed: "embed-e5-small", Engine: "engine-llama-cpu"}
		if ram >= 8*gib && h.Cores >= 8 {
			r.LLM = "qwen3-0.6b"
		}
		// a strong CPU can afford better speech recognition than "base"
		if h.Cores >= 12 && ram >= 16*gib {
			r.Speech = "whisper-small"
		}
	}
	if gpu != nil {
		r.Reasons = append(r.Reasons, fmt.Sprintf("%s with %s of video memory; %s kept free for projection.", gpu.Name, gbString(gpu.VRAMBytes), gbString(projectionReserve)))
	} else {
		r.Reasons = append(r.Reasons, "No graphics card with enough video memory: everything runs on the processor.")
	}
	r.Reasons = append(r.Reasons, fmt.Sprintf("%s of RAM, %d CPU threads.", gbString(ram), h.Cores))
	if r.OnGPU {
		need := uint64(0)
		for _, id := range []string{r.Speech, r.Embed, r.LLM} {
			if m, ok := modelByID(id); ok {
				need += m.VRAMBytes
			}
		}
		r.Reasons = append(r.Reasons, fmt.Sprintf("These models use about %s of the %s available to AI.", gbString(need), gbString(budget)))
	}
	if r.LLM == "" {
		r.Reasons = append(r.Reasons, "No reasoning model: spoken references and quoted verses are still found.")
	}
	return r
}

func gbString(b uint64) string {
	return fmt.Sprintf("%.1f GB", float64(b)/float64(gib))
}
