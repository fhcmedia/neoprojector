package verseai

import "testing"

func TestRecommend(t *testing.T) {
	cases := []struct {
		name string
		hw   Hardware
		tier Tier
		llm  string
		gpu  bool
	}{
		{"church PC: RX 6650 XT 8 GB, 16 GB RAM", Hardware{Cores: 24, RAMBytes: 16 * gib, GPUs: []GPU{
			{Name: "AMD Radeon RX 6650 XT", Vendor: "amd", VRAMBytes: 8 * gib, Discrete: true},
			{Name: "AMD Radeon(TM) Graphics", Vendor: "amd", VRAMBytes: 486 << 20},
		}}, TierFull, "qwen3-4b", true},
		{"6 GB card", Hardware{Cores: 12, RAMBytes: 16 * gib, GPUs: []GPU{{Name: "RTX 2060", Vendor: "nvidia", VRAMBytes: 6 * gib, Discrete: true}}}, TierMedium, "qwen3-1.7b", true},
		{"integrated graphics only, 16 GB", Hardware{Cores: 8, RAMBytes: 16 * gib, GPUs: []GPU{{Name: "Intel UHD", Vendor: "intel", VRAMBytes: 128 << 20}}}, TierLight, "qwen3-0.6b", false},
		{"old laptop", Hardware{Cores: 4, RAMBytes: 8 * gib}, TierLight, "", false},
	}
	for _, c := range cases {
		r := Recommend(c.hw)
		if r.Tier != c.tier || r.LLM != c.llm || r.OnGPU != c.gpu {
			t.Errorf("%s: got tier=%s llm=%q gpu=%v, want %s %q %v", c.name, r.Tier, r.LLM, r.OnGPU, c.tier, c.llm, c.gpu)
		}
		for _, id := range []string{r.Speech, r.Embed, r.LLM, r.Engine} {
			if _, ok := modelByID(id); id != "" && !ok {
				t.Errorf("%s: %q is not in the catalog", c.name, id)
			}
		}
	}
}

func TestFullTierFitsTheChurchCard(t *testing.T) {
	var need uint64
	for _, id := range []string{"whisper-turbo", "embed-bge-m3", "qwen3-4b"} {
		m, _ := modelByID(id)
		need += m.VRAMBytes
	}
	if need > 8*gib-projectionReserve {
		t.Fatalf("full tier needs %s, more than the 6 GB left on an 8 GB card", gbString(need))
	}
}
