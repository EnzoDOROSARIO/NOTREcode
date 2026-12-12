;; wasm-text: a notrecode plugin written directly in WebAssembly text, for the Extism runtime (no WASI).
;; Build: node packages/language-host/examples/wasm/build.ts (writes text.wasm, checked in).
;; Exports: hello (the hello document), one function per contribution (payload JSON in, result JSON out).
(module
  (import "extism:host/env" "input_length" (func $input_length (result i64)))
  (import "extism:host/env" "input_load_u8" (func $input_load_u8 (param i64) (result i32)))
  (import "extism:host/env" "alloc" (func $alloc (param i64) (result i64)))
  (import "extism:host/env" "store_u8" (func $store_u8 (param i64 i32)))
  (import "extism:host/env" "load_u8" (func $load_u8 (param i64) (result i32)))
  (import "extism:host/env" "length" (func $length (param i64) (result i64)))
  (import "extism:host/env" "output_set" (func $output_set (param i64 i64)))
  (import "extism:host/env" "error_set" (func $error_set (param i64)))
  (import "extism:host/user" "notrecode_invoke" (func $notrecode_invoke (param i64) (result i64)))
  (memory 1)
  (data (i32.const 1024) "{\"operation\":\"demo.name\",\"input\":{}}\00")
  (data (i32.const 4096) "{\"protocol\":1,\"plugin\":{\"id\":\"wasm-text\",\"version\":\"1.0.0\"},\"operations\":[{\"id\":\"text.shout\",\"kind\":\"query\",\"description\":\"Upper-cases the ASCII letters of a text. Implemented in WebAssembly.\",\"input\":{\"type\":\"object\",\"properties\":{\"text\":{\"type\":\"string\"}},\"required\":[\"text\"],\"additionalProperties\":false},\"output\":{\"type\":\"object\",\"properties\":{\"text\":{\"type\":\"string\"}},\"required\":[\"text\"],\"additionalProperties\":false},\"expose\":{\"title\":\"Shout\",\"readOnly\":true}},{\"id\":\"wasm.whoami\",\"kind\":\"query\",\"description\":\"Answers whoever demo.name names, through a kernel callback the grant must allow.\",\"input\":{\"type\":\"object\",\"properties\":{}},\"output\":{\"type\":\"string\"},\"expose\":{\"title\":\"Who am I\",\"readOnly\":true}}],\"contributions\":[{\"name\":\"shout\",\"operation\":\"text.shout\",\"phase\":\"impl\"},{\"name\":\"whoami\",\"operation\":\"wasm.whoami\",\"phase\":\"impl\"}]}\00")

  (func $strlen (param $ptr i32) (result i32)
    (local $n i32)
    (block $done
      (loop $next
        (br_if $done (i32.eqz (i32.load8_u (i32.add (local.get $ptr) (local.get $n)))))
        (local.set $n (i32.add (local.get $n) (i32.const 1)))
        (br $next)))
    (local.get $n))

  ;; Copies a NUL-terminated string of linear memory into a new Extism memory block.
  (func $block_of (param $ptr i32) (result i64)
    (local $len i32) (local $block i64) (local $i i32)
    (local.set $len (call $strlen (local.get $ptr)))
    (local.set $block (call $alloc (i64.extend_i32_u (local.get $len))))
    (block $done
      (loop $next
        (br_if $done (i32.ge_u (local.get $i) (local.get $len)))
        (call $store_u8
          (i64.add (local.get $block) (i64.extend_i32_u (local.get $i)))
          (i32.load8_u (i32.add (local.get $ptr) (local.get $i))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $next)))
    (local.get $block))

  (func (export "hello") (result i32)
    (local $block i64)
    (local.set $block (call $block_of (i32.const 4096)))
    (call $output_set (local.get $block) (call $length (local.get $block)))
    (i32.const 0))

  ;; {"text":"..."}: upper-cases a-z after the first colon, leaving the character after a backslash alone.
  (func (export "shout") (result i32)
    (local $n i64) (local $i i64) (local $out i64) (local $c i32) (local $value i32) (local $escaped i32)
    (local.set $n (call $input_length))
    (local.set $out (call $alloc (local.get $n)))
    (block $done
      (loop $next
        (br_if $done (i64.ge_u (local.get $i) (local.get $n)))
        (local.set $c (call $input_load_u8 (local.get $i)))
        (if (local.get $escaped)
          (then (local.set $escaped (i32.const 0)))
          (else
            (if (i32.and (local.get $value) (i32.eq (local.get $c) (i32.const 92)))
              (then (local.set $escaped (i32.const 1)))
              (else
                (if (i32.eq (local.get $c) (i32.const 58))
                  (then (local.set $value (i32.const 1)))
                  (else
                    (if (i32.and (local.get $value)
                          (i32.and (i32.ge_u (local.get $c) (i32.const 97)) (i32.le_u (local.get $c) (i32.const 122))))
                      (then (local.set $c (i32.sub (local.get $c) (i32.const 32)))))))))))
        (call $store_u8 (i64.add (local.get $out) (local.get $i)) (local.get $c))
        (local.set $i (i64.add (local.get $i) (i64.const 1)))
        (br $next)))
    (call $output_set (local.get $out) (local.get $n))
    (i32.const 0))

  ;; Calls the kernel's demo.name and answers its value: the reply {"ok":<value>} minus its 6-byte head and 1-byte tail.
  ;; Any other reply is {"error":...}, set as the call's error so the host fails the call with it.
  (func (export "whoami") (result i32)
    (local $reply i64) (local $len i64) (local $out i64) (local $i i64)
    (local.set $reply (call $notrecode_invoke (call $block_of (i32.const 1024))))
    (local.set $len (i64.sub (call $length (local.get $reply)) (i64.const 7)))
    (if (i32.ne (call $load_u8 (i64.add (local.get $reply) (i64.const 2))) (i32.const 111))
      (then
        (call $error_set (local.get $reply))
        (return (i32.const 1))))
    (local.set $out (call $alloc (local.get $len)))
    (block $done
      (loop $next
        (br_if $done (i64.ge_u (local.get $i) (local.get $len)))
        (call $store_u8
          (i64.add (local.get $out) (local.get $i))
          (call $load_u8 (i64.add (local.get $reply) (i64.add (local.get $i) (i64.const 6)))))
        (local.set $i (i64.add (local.get $i) (i64.const 1)))
        (br $next)))
    (call $output_set (local.get $out) (local.get $len))
    (i32.const 0)))
