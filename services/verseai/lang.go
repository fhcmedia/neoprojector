package verseai

import (
	"regexp"
	"strconv"
	"strings"
)

// Heard is one phrase's text and, when whisper was asked to find the
// language itself ("auto"), the language it heard and how sure it was.
type Heard struct {
	Text     string  `json:"text"`
	Language string  `json:"language"` // whisper's code ("ru", "en", "es"…); "" when not detected
	Prob     float64 `json:"prob"`     // 0..1; 0 when not detected
}

// whisperLangs maps whisper's full language names (whisper-server's
// "language" field in verbose_json) to its codes, for servers too old to
// send language_probabilities.
var whisperLangs = map[string]string{
	"english": "en", "chinese": "zh", "german": "de", "spanish": "es", "russian": "ru", "korean": "ko",
	"french": "fr", "japanese": "ja", "portuguese": "pt", "turkish": "tr", "polish": "pl", "catalan": "ca",
	"dutch": "nl", "arabic": "ar", "swedish": "sv", "italian": "it", "indonesian": "id", "hindi": "hi",
	"finnish": "fi", "vietnamese": "vi", "hebrew": "he", "ukrainian": "uk", "greek": "el", "malay": "ms",
	"czech": "cs", "romanian": "ro", "danish": "da", "hungarian": "hu", "tamil": "ta", "norwegian": "no",
	"thai": "th", "urdu": "ur", "croatian": "hr", "bulgarian": "bg", "lithuanian": "lt", "latin": "la",
	"maori": "mi", "malayalam": "ml", "welsh": "cy", "slovak": "sk", "telugu": "te", "persian": "fa",
	"latvian": "lv", "bengali": "bn", "serbian": "sr", "azerbaijani": "az", "slovenian": "sl", "kannada": "kn",
	"estonian": "et", "macedonian": "mk", "breton": "br", "basque": "eu", "icelandic": "is", "armenian": "hy",
	"nepali": "ne", "mongolian": "mn", "bosnian": "bs", "kazakh": "kk", "albanian": "sq", "swahili": "sw",
	"galician": "gl", "marathi": "mr", "punjabi": "pa", "sinhala": "si", "khmer": "km", "shona": "sn",
	"yoruba": "yo", "somali": "so", "afrikaans": "af", "occitan": "oc", "georgian": "ka", "belarusian": "be",
	"tajik": "tg", "sindhi": "sd", "gujarati": "gu", "amharic": "am", "yiddish": "yi", "lao": "lo",
	"uzbek": "uz", "faroese": "fo", "haitian creole": "ht", "pashto": "ps", "turkmen": "tk", "nynorsk": "nn",
	"maltese": "mt", "sanskrit": "sa", "luxembourgish": "lb", "myanmar": "my", "tibetan": "bo", "tagalog": "tl",
	"malagasy": "mg", "assamese": "as", "tatar": "tt", "hawaiian": "haw", "lingala": "ln", "hausa": "ha",
	"bashkir": "ba", "javanese": "jw", "sundanese": "su", "cantonese": "yue",
}

// langCode turns whisper's language as sent ("russian" or "ru") into its code.
func langCode(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	if c, ok := whisperLangs[s]; ok {
		return c
	}
	if len(s) >= 2 && len(s) <= 3 {
		return s
	}
	return ""
}

// bestLang picks the most likely language from whisper-server's
// language_probabilities; falls back to the named language with no score.
func bestLang(probs map[string]float64, named string) (string, float64) {
	code, p := "", 0.0
	for c, v := range probs {
		if v > p {
			code, p = c, v
		}
	}
	if code != "" {
		return code, p
	}
	return langCode(named), 0
}

// whisper-cli prints this to stderr when asked for "auto" (without -np)
var cliDetected = regexp.MustCompile(`auto-detected language:\s*([a-z]{2,3})\s*\(p\s*=\s*([0-9.]+)\)`)

// cliLang reads the language whisper-cli found from its log output.
func cliLang(stderr string) (string, float64) {
	m := cliDetected.FindAllStringSubmatch(stderr, -1)
	if len(m) == 0 {
		return "", 0
	}
	last := m[len(m)-1]
	p, _ := strconv.ParseFloat(last[2], 64)
	return last[1], p
}
