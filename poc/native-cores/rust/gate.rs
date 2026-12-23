// The pure cores, on a corpus read from stdin (see ../README.md for the format).
// rustc -O -C target-cpu=x86-64-v3 -C panic=abort gate.rs -o gate-rust && ./gate-rust 20 < corpus.bin
use std::hint::black_box;
use std::io::Read;
use std::time::Instant;

const EXTENSIONS: [&[u8]; 4] = [b".tsx", b".jsx", b".ts", b".js"];
const STRICT_DOM: &str = "yumcss/react-strict-dom";

/// The standard library's text search. It measured no faster than a loop over the first byte: Rust keeps its fast search in
/// the `memchr` crate, Blood has one in its standard library.
fn find(text: &[u8], from: usize, needle: &str) -> Option<usize> {
    // SAFETY: `main` checked the corpus, and `from` always follows a whole ASCII character.
    let rest = unsafe { std::str::from_utf8_unchecked(text.get(from..)?) };
    rest.find(needle).map(|at| from + at)
}

fn quoted_source(text: &[u8], name: &str) -> bool {
    let mut from = 0;
    while let Some(at) = find(text, from, name) {
        from = at + 1;
        if at == 0 || !matches!(text[at - 1], b'"' | b'\'' | b'/') {
            continue;
        }
        let mut rest = &text[at + name.len()..];
        rest = rest.strip_prefix(b".generated").unwrap_or(rest);
        for extension in EXTENSIONS {
            if let Some(after) = rest.strip_prefix(extension) {
                rest = after;
                break;
            }
        }
        if matches!(rest.first(), Some(b'"' | b'\'')) {
            return true;
        }
    }
    false
}

fn escaped_after(text: &[u8], keyword: &str) -> bool {
    let mut from = 0;
    while let Some(at) = find(text, from, keyword) {
        from = at + 1;
        if at > 0 && (text[at - 1].is_ascii_alphanumeric() || text[at - 1] == b'_') {
            continue;
        }
        let mut next = at + keyword.len();
        while next < text.len() && matches!(text[next], 9..=13 | 32 | 0xa0) {
            next += 1;
        }
        match text.get(next) {
            Some(b'/') if matches!(text.get(next + 1), Some(b'*' | b'/')) => return true,
            Some(&quote @ (b'"' | b'\'')) => {
                for &byte in &text[next + 1..] {
                    if byte == b'\\' {
                        return true;
                    }
                    if byte == quote || byte == b'\n' {
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    false
}

fn may_import_css(text: &[u8]) -> bool {
    quoted_source(text, "css")
        || quoted_source(text, "design")
        || find(text, 0, STRICT_DOM).is_some()
        || (text.contains(&b'\\') && (escaped_after(text, "from") || escaped_after(text, "import")))
}

fn mix(hash: u32, value: u32) -> u32 {
    hash.wrapping_mul(31).wrapping_add(value)
}

fn gate(files: &[&[u8]]) -> (u32, u32) {
    let (mut count, mut hash) = (0, 0);
    for (index, text) in files.iter().enumerate() {
        if may_import_css(text) {
            count += 1;
            hash = mix(hash, index as u32);
        }
    }
    (count, hash)
}

fn positions(files: &[&[u8]]) -> (u32, u32) {
    let (mut count, mut hash) = (0, 0);
    for text in files {
        let (mut line, mut line_start, mut at) = (1, 0, 0);
        while let Some(found) = find(text, at, "css") {
            // Offsets only grow, so the lines are counted on the way: no table at all.
            for (step, &byte) in text[at..found].iter().enumerate() {
                if byte == b'\n' {
                    line += 1;
                    line_start = at + step + 1;
                }
            }
            count += 1;
            hash = mix(mix(hash, line), (found - line_start + 1) as u32);
            at = found + 1;
        }
    }
    (count, hash)
}

/// Bytes the file takes as one JSON string. No branch per byte, so the compiler checks 32 bytes at a time.
fn json_size(files: &[&[u8]]) -> (u32, u32) {
    let mut hash = 0;
    for text in files {
        let mut extra = 0u32;
        for &byte in *text {
            let short = matches!(byte, b'"' | b'\\' | 8 | 9 | 10 | 12 | 13);
            // `\n` adds one byte, `\u0001` adds five.
            extra += u32::from(short) + 5 * u32::from(byte < 0x20 && !short);
        }
        hash = mix(hash, text.len() as u32 + 2 + extra);
    }
    (files.len() as u32, hash)
}

fn measure(name: &str, rounds: u32, files: &[&[u8]], core: fn(&[&[u8]]) -> (u32, u32)) {
    let mut best = u128::MAX;
    let mut result = (0, 0);
    for _ in 0..rounds {
        let started = Instant::now();
        result = black_box(core(black_box(files)));
        best = best.min(started.elapsed().as_nanos());
    }
    println!("{name} {} {} {best}", result.0, result.1);
}

fn main() {
    let rounds = std::env::args().nth(1).and_then(|value| value.parse().ok()).unwrap_or(20);
    let mut corpus = Vec::new();
    std::io::stdin().read_to_end(&mut corpus).expect("read the corpus from stdin");
    std::str::from_utf8(&corpus).expect("the corpus is UTF-8");
    let mut files = Vec::new();
    let mut at = 0;
    while at < corpus.len() {
        let mut length = 0;
        while corpus[at] != b'\n' {
            length = length * 10 + usize::from(corpus[at] - b'0');
            at += 1;
        }
        files.push(&corpus[at + 1..at + 1 + length]);
        at += 1 + length;
    }
    measure("gate", rounds, &files, gate);
    measure("positions", rounds, &files, positions);
    measure("json-size", rounds, &files, json_size);
}
