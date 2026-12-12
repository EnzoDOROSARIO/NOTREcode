// hash-tools: a notrecode plugin written in Go, standard library only. It speaks the language host's protocol 1:
// JSON lines over stdio (packages/language-host/src/protocol.ts).
package main

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"sync"
)

type frame struct {
	T            string          `json:"t"`
	ID           int             `json:"id"`
	Contribution string          `json:"contribution"`
	Payload      json.RawMessage `json:"payload"`
}

type textInput struct {
	Text string `json:"text"`
}

var hello = map[string]any{
	"t":        "hello",
	"protocol": 1,
	"plugin":   map[string]string{"id": "hash-tools", "version": "1.0.0"},
	"operations": []any{
		map[string]any{
			"id":          "hash.sha256",
			"kind":        "query",
			"description": "Hashes a text with SHA-256 and answers its hex digest. Implemented in Go.",
			"input": map[string]any{
				"type":                 "object",
				"properties":           map[string]any{"text": map[string]any{"type": "string"}},
				"required":             []string{"text"},
				"additionalProperties": false,
			},
			"output": map[string]any{
				"type":                 "object",
				"properties":           map[string]any{"hex": map[string]any{"type": "string", "minLength": 64, "maxLength": 64}},
				"required":             []string{"hex"},
				"additionalProperties": false,
			},
			"expose": map[string]any{"title": "SHA-256", "readOnly": true},
		},
	},
	"contributions": []any{
		map[string]any{"name": "sha256", "operation": "hash.sha256", "phase": "impl"},
	},
}

func main() {
	var lock sync.Mutex
	out := json.NewEncoder(os.Stdout)
	send := func(value any) {
		lock.Lock()
		defer lock.Unlock()
		_ = out.Encode(value)
	}
	send(hello)
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 1024*1024), 16*1024*1024)
	for scanner.Scan() {
		var request frame
		if err := json.Unmarshal(scanner.Bytes(), &request); err != nil || request.T != "invoke" {
			continue
		}
		go func(request frame) {
			var input textInput
			if err := json.Unmarshal(request.Payload, &input); err != nil {
				send(map[string]any{"t": "fault", "id": request.ID, "message": err.Error(), "hint": "Report this: the host sent an input hash-tools cannot read."})
				return
			}
			sum := sha256.Sum256([]byte(input.Text))
			send(map[string]any{"t": "result", "id": request.ID, "value": map[string]string{"hex": hex.EncodeToString(sum[:])}})
		}(request)
	}
}
