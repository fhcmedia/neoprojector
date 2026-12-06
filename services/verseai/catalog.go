package verseai

import "strings"

// Kind is what a model does in the pipeline.
type Kind string

const (
	KindSpeech Kind = "speech" // speech to text (whisper.cpp)
	KindEmbed  Kind = "embed"  // verse matching (llama.cpp, embeddings)
	KindLLM    Kind = "llm"    // reasoning on unclear references (llama.cpp)
	KindEngine Kind = "engine" // the runtimes themselves (zips)
)

// Model is one downloadable file. Sizes and SHA-256 come from the
// Hugging Face / GitHub release listings and are checked after download.
type Model struct {
	ID      string `json:"id"`
	Kind    Kind   `json:"kind"`
	Name    string `json:"name"`
	Note    string `json:"note"`
	File    string `json:"file"`
	URL     string `json:"url"`
	Size    int64  `json:"size"`
	SHA256  string `json:"sha256"`
	License string `json:"license"`
	// VRAMBytes is roughly what it occupies when loaded on the GPU.
	VRAMBytes uint64 `json:"vramBytes"`
	Zip       bool   `json:"zip"`
}

const hf = "https://huggingface.co/"

var Catalog = []Model{
	// GigaAM: Russian speech model (Sber, MIT) run by sherpa-onnx; stays loaded, ~0.1 s a
	// phrase on the processor (church PC, 4 threads) against ~2 s for Whisper turbo
	{ID: "gigaam-v4", Kind: KindSpeech, Name: "GigaAM v4 (Russian + English)", Note: "Fastest and most accurate for Russian sermons; punctuated", File: "gigaam-v4",
		URL: "https://github.com/fhcmedia/neoprojector/releases/download/sherpa-engine-v2.0.3/gigaam-v4-rnnt-punct-ru-en.zip", Size: 166007466, SHA256: "1e23a6c87c918d6c91b4dcf1fc18a042992c52de7099403f539399c8e1f56625", License: "MIT", Zip: true},
	{ID: "whisper-turbo", Kind: KindSpeech, Name: "Whisper large-v3 turbo", Note: "Best accuracy for Russian and English sermons", File: "ggml-large-v3-turbo-q5_0.bin",
		URL: hf + "ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin", Size: 574041195, SHA256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2", License: "MIT", VRAMBytes: 1300 << 20},
	{ID: "whisper-small", Kind: KindSpeech, Name: "Whisper small", Note: "Good accuracy, much lighter", File: "ggml-small-q5_1.bin",
		URL: hf + "ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin", Size: 190085487, SHA256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb", License: "MIT", VRAMBytes: 500 << 20},
	{ID: "whisper-base", Kind: KindSpeech, Name: "Whisper base", Note: "Fastest; misses more words", File: "ggml-base-q5_1.bin",
		URL: hf + "ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin", Size: 59707625, SHA256: "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898", License: "MIT", VRAMBytes: 200 << 20},

	{ID: "embed-bge-m3", Kind: KindEmbed, Name: "BGE-M3", Note: "Best Russian/English verse matching", File: "bge-m3-q8_0.gguf",
		URL: hf + "ggml-org/bge-m3-Q8_0-GGUF/resolve/main/bge-m3-q8_0.gguf", Size: 634553760, SHA256: "aa473d51f451a22f0fcf39ba3330c14bed38a385712b1113440f69df4047a173", License: "MIT", VRAMBytes: 900 << 20},
	{ID: "embed-e5-small", Kind: KindEmbed, Name: "Multilingual E5 small", Note: "Light verse matching", File: "multilingual-e5-small-Q8_0.gguf",
		// cstr's conversion fails to load in llama.cpp b12847 ("bert model needs to define token type count")
		URL: hf + "keisuke-miyako/multilingual-e5-small-gguf-q8_0/resolve/main/multilingual-e5-small-Q8_0.gguf", Size: 131953504, SHA256: "0d5a5a0b0ad84faad6357a6145e769b0661f0efbf53acf74598afc34dab454f4", License: "MIT", VRAMBytes: 250 << 20},

	{ID: "qwen3-4b", Kind: KindLLM, Name: "Qwen3 4B", Note: "Understands unclear references (“the next verse”, “back to verse 5”)", File: "Qwen3-4B-Q4_K_M.gguf",
		URL: hf + "Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf", Size: 2497280256, SHA256: "7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5", License: "Apache-2.0", VRAMBytes: 3200 << 20},
	{ID: "qwen3-1.7b", Kind: KindLLM, Name: "Qwen3 1.7B", Note: "Lighter reasoning", File: "Qwen3-1.7B-Q8_0.gguf",
		URL: hf + "Qwen/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q8_0.gguf", Size: 1834426016, SHA256: "061b54daade076b5d3362dac252678d17da8c68f07560be70818cace6590cb1a", License: "Apache-2.0", VRAMBytes: 2200 << 20},
	{ID: "qwen3-0.6b", Kind: KindLLM, Name: "Qwen3 0.6B", Note: "Smallest; runs on the CPU", File: "Qwen3-0.6B-Q8_0.gguf",
		URL: hf + "Qwen/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q8_0.gguf", Size: 639446688, SHA256: "9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031", License: "Apache-2.0", VRAMBytes: 900 << 20},

	{ID: "engine-llama-vulkan", Kind: KindEngine, Name: "llama.cpp (Vulkan)", Note: "Runs Qwen and verse matching on AMD, NVIDIA or Intel graphics", File: "llama-vulkan",
		URL: "https://github.com/ggml-org/llama.cpp/releases/download/b12847/llama-b12847-bin-win-vulkan-x64.zip", Size: 39401171, SHA256: "f6eb269849e7417fb29236fa54a2ead43f34868ea0a11ed4882cf86086ebd896", License: "MIT", Zip: true},
	{ID: "engine-llama-cpu", Kind: KindEngine, Name: "llama.cpp (CPU)", Note: "For computers without a usable graphics card", File: "llama-cpu",
		URL: "https://github.com/ggml-org/llama.cpp/releases/download/b12847/llama-b12847-bin-win-cpu-x64.zip", Size: 25416071, SHA256: "46021d98ce4912079b9aadae88ab24b4980dda3df40d07797e0dc7c9818462c2", License: "MIT", Zip: true},
	{ID: "engine-whisper-vulkan", Kind: KindEngine, Name: "whisper.cpp (Vulkan)", Note: "Speech to text on the graphics card: much faster than the processor", File: "whisper-vulkan",
		URL: "https://github.com/fhcmedia/neoprojector/releases/download/whisper-engine-v1.9.6/whisper-vulkan-v1.9.6-win-x64.zip", Size: 13727761, SHA256: "24a1c16d1bb1b7c35caf4a21f85fab777883d275d5cb9bac25782ffc34b2c22f", License: "MIT", Zip: true},
	{ID: "engine-sherpa", Kind: KindEngine, Name: "sherpa-onnx", Note: "Runs GigaAM speech recognition", File: "sherpa-onnx-mt",
		URL: "https://github.com/fhcmedia/neoprojector/releases/download/sherpa-engine-v2.0.3/sherpa-onnx-v2.0.3-win-x64-mt.zip", Size: 22784472, SHA256: "33cb6e464e09d69c9a229361ea79905dabcab282076a04a6efc06a9bd8e6bdcb", License: "Apache-2.0", Zip: true},
	{ID: "engine-whisper-cpu", Kind: KindEngine, Name: "whisper.cpp", Note: "Speech to text", File: "whisper-cpu",
		URL: "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip", Size: 9168428, SHA256: "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b", License: "MIT", Zip: true},
}

func modelByID(id string) (Model, bool) {
	for _, m := range Catalog {
		if m.ID == id {
			return m, true
		}
	}
	return Model{}, false
}

func containsFold(s string, subs ...string) bool {
	s = strings.ToLower(s)
	for _, x := range subs {
		if strings.Contains(s, x) {
			return true
		}
	}
	return false
}
