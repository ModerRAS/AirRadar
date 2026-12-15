//! HTML to plain-text extraction tuned for schedule pages.
//!
//! Removes script/style/navigation/footer boilerplate, prefers the main
//! content block, decodes entities and collapses whitespace so the regex and
//! LLM extractors see one compact text stream.
//!
//! When a page has no explicit `<main>`/`<article>` wrapper, a lightweight
//! readability-style scorer picks the densest content container: text blocks
//! (paragraphs, table cells, list items) vote for their parent and
//! grandparent, while link-heavy, navigation-like and class/id-penalised
//! containers are discounted. This mirrors the approach used by Mozilla
//! Readability, trafilatura and dom_smoothie without pulling in a DOM crate.

use std::sync::LazyLock;

use regex::Regex;

use crate::util::truncate_chars;

/// Maximum characters returned by to_text.
pub const DEFAULT_TEXT_LIMIT: usize = 200_000;

static COMMENT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)<!--.*?-->").expect("valid comment regex"));

static JUNK_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?is)<(?:script|style|noscript|svg|template|iframe|nav|footer|header|aside)\b[^>]*>",
        r".*?</(?:script|style|noscript|svg|template|iframe|nav|footer|header|aside)\s*>"
    ))
    .expect("valid junk tag regex")
});

static MAIN_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<main\b[^>]*>(.*?)</main\s*>").expect("valid main regex"));

static ARTICLE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?is)<article\b[^>]*>(.*?)</article\s*>").expect("valid article regex")
});

static BODY_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<body\b[^>]*>(.*?)</body\s*>").expect("valid body regex"));

/// Candidate containers for the readability-style main-content scorer.
const CANDIDATE_TAGS: &[&str] = &[
    "article", "main", "div", "section", "table", "ul", "ol", "dl", "body",
];

const VOID_TAGS: &[&str] = &[
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source",
    "track", "wbr",
];

/// Block elements whose aggregated text votes for their container.
const TEXT_BLOCK_TAGS: &[&str] = &[
    "p",
    "pre",
    "td",
    "th",
    "blockquote",
    "li",
    "dd",
    "dt",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "figcaption",
    "caption",
];

const POSITIVE_TOKENS: &[&str] = &[
    "content",
    "main",
    "article",
    "entry",
    "post",
    "text",
    "body",
    "news",
    "detail",
    "details",
    "schedule",
    "calendar",
    "program",
    "programs",
    "info",
    "description",
    "summary",
    "episode",
    "episodes",
];

const NEGATIVE_TOKENS: &[&str] = &[
    "nav",
    "menu",
    "side",
    "footer",
    "header",
    "masthead",
    "breadcrumb",
    "breadcrumbs",
    "comment",
    "comments",
    "share",
    "social",
    "related",
    "recommend",
    "recommended",
    "widget",
    "widgets",
    "ranking",
    "rank",
    "popular",
    "pager",
    "tags",
    "tagcloud",
    "extra",
    "ad",
    "ads",
];

const NEGATIVE_PREFIXES: &[&str] = &[
    "sidebar",
    "navbar",
    "navigation",
    "comment",
    "disqus",
    "share",
    "social",
    "related",
    "recommend",
    "widget",
    "pagination",
    "advert",
    "sponsor",
    "banner",
    "popup",
    "modal",
    "toolbar",
    "copyright",
    "login",
    "subscribe",
    "cookie",
    "promo",
    "follow",
    "footer",
    "header",
];

const CJK_POSITIVE: &[&str] = &[
    "本文",
    "正文",
    "内容",
    "番組表",
    "番組",
    "放送",
    "スケジュール",
];

const CJK_NEGATIVE: &[&str] = &["広告", "サイドバー", "ナビ", "フッター", "ヘッダー"];

static ATTR_HINT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)(?:^|\s)(?:class|id)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#)
        .expect("valid attr hint regex")
});

#[derive(Debug, Clone, Copy, Default)]
struct Hints {
    positive: bool,
    negative: bool,
}

#[derive(Debug)]
struct Frame {
    name: String,
    candidate: Option<usize>,
    cand_ancestor: Option<usize>,
    is_link: bool,
    text: usize,
    link_text: usize,
    punct: usize,
}

#[derive(Debug)]
struct Candidate {
    parent: Option<usize>,
    start: usize,
    end: usize,
    text: usize,
    link_text: usize,
    punct: usize,
    score: f64,
    closed: bool,
}

fn base_score(tag: &str, hints: Hints) -> f64 {
    let tag_score = match tag {
        "article" | "main" => 10.0,
        "div" | "section" | "table" => 5.0,
        "ul" | "ol" | "dl" => 3.0,
        _ => 0.0,
    };
    let hint_score = if hints.positive && !hints.negative {
        25.0
    } else if hints.negative && !hints.positive {
        -25.0
    } else {
        0.0
    };
    tag_score + hint_score
}

fn token_matches(token: &str, exact: &[&str], prefixes: &[&str]) -> bool {
    exact.contains(&token) || prefixes.iter().any(|word| token.starts_with(word))
}

fn class_hints(attrs: &str) -> Hints {
    let mut hints = Hints::default();
    for captures in ATTR_HINT_RE.captures_iter(attrs) {
        let value = captures
            .get(1)
            .or_else(|| captures.get(2))
            .or_else(|| captures.get(3))
            .map(|matched| matched.as_str())
            .unwrap_or("");
        let lower = value.to_lowercase();
        for token in lower.split(|ch: char| !ch.is_alphanumeric()) {
            if token.is_empty() {
                continue;
            }
            if POSITIVE_TOKENS.contains(&token) {
                hints.positive = true;
            }
            if token_matches(token, NEGATIVE_TOKENS, NEGATIVE_PREFIXES) {
                hints.negative = true;
            }
        }
        if CJK_POSITIVE.iter().any(|word| lower.contains(word)) {
            hints.positive = true;
        }
        if CJK_NEGATIVE.iter().any(|word| lower.contains(word)) {
            hints.negative = true;
        }
    }
    hints
}

fn is_text_block(name: &str) -> bool {
    TEXT_BLOCK_TAGS.contains(&name)
}

fn content_contribution(text: usize, link_text: usize, punct: usize) -> f64 {
    if text < 25 {
        return 0.0;
    }
    let link_ratio = (link_text as f64 / text as f64).min(1.0);
    if link_ratio > 0.5 {
        return 0.0;
    }
    (1.0 + punct as f64 + (text as f64 / 100.0).min(3.0)) * (1.0 - link_ratio)
}

fn add_contribution(candidates: &mut [Candidate], target: Option<usize>, points: f64) {
    let Some(id) = target else {
        return;
    };
    candidates[id].score += points;
    if let Some(parent) = candidates[id].parent {
        candidates[parent].score += points * 0.5;
    }
}

fn push_text(frames: &mut [Frame], text: &str, link_depth: usize) {
    let decoded = decode_entities(text);
    let mut chars = 0usize;
    let mut punct = 0usize;
    for ch in decoded.chars() {
        if ch.is_whitespace() {
            continue;
        }
        chars += 1;
        if matches!(ch, '，' | ',' | '、' | '。' | '．' | '.') {
            punct += 1;
        }
    }
    if chars == 0 {
        return;
    }
    if let Some(top) = frames.last_mut() {
        top.text += chars;
        top.punct += punct;
        if link_depth > 0 {
            top.link_text += chars;
        }
    }
}

fn finalize_top(
    frames: &mut Vec<Frame>,
    candidates: &mut [Candidate],
    end: usize,
    link_depth: &mut usize,
) {
    let Some(frame) = frames.pop() else {
        return;
    };
    if frame.is_link {
        *link_depth = link_depth.saturating_sub(1);
    }
    if is_text_block(&frame.name) {
        let points = content_contribution(frame.text, frame.link_text, frame.punct);
        add_contribution(candidates, frame.cand_ancestor, points);
    }
    if let Some(id) = frame.candidate {
        let candidate = &mut candidates[id];
        candidate.end = end;
        candidate.text = frame.text;
        candidate.link_text = frame.link_text;
        candidate.punct = frame.punct;
        candidate.closed = true;
    }
    if let Some(parent) = frames.last_mut() {
        parent.text += frame.text;
        parent.link_text += frame.link_text;
        parent.punct += frame.punct;
    }
}

fn close_frames(
    name: &str,
    close_start: usize,
    frames: &mut Vec<Frame>,
    candidates: &mut Vec<Candidate>,
    link_depth: &mut usize,
) {
    let Some(index) = frames.iter().rposition(|frame| frame.name == name) else {
        return;
    };
    while frames.len() > index {
        finalize_top(frames, candidates, close_start, link_depth);
    }
}

fn scan_candidates(html: &str) -> (Vec<Candidate>, usize) {
    let mut frames: Vec<Frame> = vec![Frame {
        name: String::new(),
        candidate: None,
        cand_ancestor: None,
        is_link: false,
        text: 0,
        link_text: 0,
        punct: 0,
    }];
    let mut candidates: Vec<Candidate> = Vec::new();
    let mut link_depth = 0usize;
    let mut pos = 0usize;
    while pos < html.len() {
        let Some(relative) = html[pos..].find('<') else {
            push_text(&mut frames, &html[pos..], link_depth);
            break;
        };
        let lt = pos + relative;
        if lt > pos {
            push_text(&mut frames, &html[pos..lt], link_depth);
        }
        let rest = &html[lt..];
        if rest.starts_with("<!--") {
            match rest.find("-->") {
                Some(end) => {
                    pos = lt + end + 3;
                    continue;
                }
                None => break,
            }
        }
        if rest.starts_with("<!") || rest.starts_with("<?") {
            match rest.find('>') {
                Some(end) => {
                    pos = lt + end + 1;
                    continue;
                }
                None => break,
            }
        }
        let after = html.as_bytes().get(lt + 1).copied();
        if !matches!(after, Some(byte) if byte.is_ascii_alphabetic() || byte == b'/') {
            push_text(&mut frames, "<", link_depth);
            pos = lt + 1;
            continue;
        }
        let Some(end) = rest.find('>') else {
            push_text(&mut frames, rest, link_depth);
            break;
        };
        let gt = lt + end;
        let inner = &html[lt + 1..gt];
        let closing = inner.starts_with('/');
        let trimmed = if closing { &inner[1..] } else { inner };
        let name_end = trimmed
            .find(|ch: char| !(ch.is_ascii_alphanumeric() || ch == '-' || ch == ':'))
            .unwrap_or(trimmed.len());
        let name = trimmed[..name_end].to_ascii_lowercase();
        let rest_attrs = &trimmed[name_end..];
        let self_closing = rest_attrs.trim_end().ends_with('/');
        let attrs = rest_attrs.trim_end().trim_end_matches('/');
        pos = gt + 1;
        if name.is_empty() {
            continue;
        }
        if closing {
            close_frames(&name, lt, &mut frames, &mut candidates, &mut link_depth);
            continue;
        }
        if VOID_TAGS.contains(&name.as_str()) || self_closing {
            continue;
        }
        let hints = class_hints(attrs);
        let tag = CANDIDATE_TAGS.iter().copied().find(|tag| *tag == name);
        let cand_ancestor = frames.iter().rev().find_map(|frame| frame.candidate);
        let candidate = tag.map(|tag| {
            let id = candidates.len();
            let score = base_score(tag, hints);
            candidates.push(Candidate {
                parent: cand_ancestor,
                start: pos,
                end: html.len(),
                text: 0,
                link_text: 0,
                punct: 0,
                score,
                closed: false,
            });
            id
        });
        if name == "a" {
            link_depth += 1;
        }
        frames.push(Frame {
            is_link: name == "a",
            name,
            candidate,
            cand_ancestor,
            text: 0,
            link_text: 0,
            punct: 0,
        });
    }
    while frames.len() > 1 {
        finalize_top(&mut frames, &mut candidates, html.len(), &mut link_depth);
    }
    let root_text = frames.first().map(|frame| frame.text).unwrap_or(0);
    (candidates, root_text)
}

fn candidate_score(candidate: &Candidate) -> f64 {
    let text = candidate.text as f64;
    let link_ratio = if candidate.text == 0 {
        0.0
    } else {
        (candidate.link_text as f64 / text).min(1.0)
    };
    let density = (text / 100.0).min(10.0) + candidate.punct as f64 * 0.5;
    candidate.score + density * (1.0 - link_ratio * 0.8)
}

/// Return the inner byte range of the best content container, if one is
/// clearly dominant. Used only when the page has no `<main>`/`<article>`.
fn main_content_range(html: &str) -> Option<(usize, usize)> {
    let (candidates, root_text) = scan_candidates(html);
    let min_text = 30usize.max((root_text * 30).div_ceil(100));
    let mut best: Option<(usize, f64)> = None;
    for (id, candidate) in candidates.iter().enumerate() {
        if !candidate.closed || candidate.text < min_text {
            continue;
        }
        let score = candidate_score(candidate);
        if best.map(|(_, current)| score > current).unwrap_or(true) {
            best = Some((id, score));
        }
    }
    let (mut best_id, _) = best?;
    loop {
        let parent_text = candidates[best_id].text;
        let mut next: Option<(usize, f64)> = None;
        for (id, candidate) in candidates.iter().enumerate() {
            if candidate.parent != Some(best_id) || !candidate.closed {
                continue;
            }
            if candidate.text < min_text || candidate.text * 100 < parent_text * 70 {
                continue;
            }
            let score = candidate_score(candidate);
            if next.map(|(_, current)| score > current).unwrap_or(true) {
                next = Some((id, score));
            }
        }
        match next {
            Some((id, _)) => best_id = id,
            None => break,
        }
    }
    let chosen = &candidates[best_id];
    if chosen.start >= chosen.end || chosen.end > html.len() {
        return None;
    }
    Some((chosen.start, chosen.end))
}

static TAG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)<[^>]{0,800}>").expect("valid tag regex"));

static SPACE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[ \t\r\n\u{00a0}\u{3000}]+").expect("valid space regex"));

/// Block-level closing tags become line breaks so schedule tables stay rows.
static BLOCK_END_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)</(?:p|div|li|tr|h[1-6]|section|article|dd|dt|table|ul|ol|main|header|footer|aside|figure|figcaption)\s*>",
    )
    .expect("valid block regex")
});

/// Table cells become " | " separators on the row line.
static CELL_END_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)</(?:td|th)\s*>").expect("valid cell regex"));

static BR_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<br\s*/?>").expect("valid br regex"));

/// Convert an HTML document to compact plain text.
pub fn to_text(html: &str) -> String {
    to_text_limited(html, DEFAULT_TEXT_LIMIT)
}

/// Convert HTML to text and truncate to max_chars characters.
pub fn to_text_limited(html: &str, max_chars: usize) -> String {
    if html.trim().is_empty() {
        return String::new();
    }
    let without_comments = COMMENT_RE.replace_all(html, " ");
    let cleaned = JUNK_RE.replace_all(&without_comments, " ");

    // Prefer an explicit main/article block; schedules usually live there.
    let main_content = MAIN_RE
        .captures(&cleaned)
        .and_then(|caps| caps.get(1).map(|m| m.as_str().to_string()))
        .or_else(|| {
            ARTICLE_RE
                .captures(&cleaned)
                .and_then(|caps| caps.get(1).map(|m| m.as_str().to_string()))
        });

    let body = match main_content {
        Some(content) => content,
        None => {
            let fallback = BODY_RE
                .captures(&cleaned)
                .and_then(|caps| caps.get(1).map(|m| m.as_str().to_string()))
                .unwrap_or_else(|| cleaned.to_string());
            match main_content_range(&fallback) {
                Some((start, end)) => fallback[start..end].to_string(),
                None => fallback,
            }
        }
    };

    // Preserve line structure: block ends/newlines split lines, table cells
    // become " | " so a schedule row stays on one line.
    let with_breaks = BLOCK_END_RE.replace_all(&body, "\n");
    let with_cells = CELL_END_RE.replace_all(&with_breaks, " | ");
    let with_brs = BR_RE.replace_all(&with_cells, "\n");
    let no_tags = TAG_RE.replace_all(&with_brs, " ");
    let decoded = decode_entities(&no_tags);
    let mut lines: Vec<String> = Vec::new();
    for line in decoded.lines() {
        let collapsed = SPACE_RE.replace_all(line, " ");
        let trimmed = collapsed.trim();
        if !trimmed.is_empty() {
            lines.push(trimmed.to_string());
        }
    }
    truncate_chars(&lines.join("\n"), max_chars).to_string()
}

/// Decode the common HTML entities plus numeric references.
pub fn decode_entities(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] != b'&' {
            let ch = input[index..].chars().next().expect("valid char");
            out.push(ch);
            index += ch.len_utf8();
            continue;
        }
        let rest = &input[index + 1..];
        let end = rest.find(';').filter(|offset| *offset <= 12);
        let Some(end) = end else {
            out.push('&');
            index += 1;
            continue;
        };
        let entity = &rest[..end];
        let decoded = decode_entity(entity);
        match decoded {
            Some(text) => {
                out.push_str(&text);
                index += end + 2;
            }
            None => {
                out.push('&');
                index += 1;
            }
        }
    }
    out
}

fn decode_entity(entity: &str) -> Option<String> {
    if let Some(number) = entity
        .strip_prefix("#x")
        .or_else(|| entity.strip_prefix("#X"))
    {
        let code = u32::from_str_radix(number, 16).ok()?;
        return char::from_u32(code).map(|ch| ch.to_string());
    }
    if let Some(number) = entity.strip_prefix('#') {
        let code = number.parse::<u32>().ok()?;
        return char::from_u32(code).map(|ch| ch.to_string());
    }
    let text = match entity {
        "amp" => "&",
        "lt" => "<",
        "gt" => ">",
        "quot" => "\"",
        "apos" | "#39" => "'",
        "nbsp" => " ",
        "hellip" => "...",
        "mdash" => "-",
        "ndash" => "-",
        "lsquo" | "rsquo" => "'",
        "ldquo" | "rdquo" => "\"",
        "times" => "x",
        "middot" => ".",
        "copy" => "(c)",
        "reg" => "(r)",
        "trade" => "(tm)",
        "yen" => "JPY",
        _ => return None,
    };
    Some(text.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removes_scripts_and_boilerplate() {
        let html = r#"<html><head>
            <script>var hidden = "毎週月曜 23:30";</script>
            <style>.x { color: red }</style>
            </head><body>
            <nav>home | about</nav>
            <main><h1>放送情報</h1><p>毎週土曜日 23:30 より</p></main>
            <footer>copyright</footer>
            </body></html>"#;
        let text = to_text(html);
        assert!(text.contains("毎週土曜日 23:30"));
        assert!(!text.contains("hidden"));
        assert!(!text.contains("color"));
        assert!(!text.contains("home"));
        assert!(!text.contains("copyright"));
    }

    #[test]
    fn prefers_main_over_sidebar() {
        let html = r#"<html><body>
            <div class="sidebar">OTHER SHOW 毎週月曜 01:00</div>
            <main>MY SHOW 毎週火曜 22:30</main>
            </body></html>"#;
        let text = to_text(html);
        assert!(text.contains("MY SHOW"));
        assert!(!text.contains("OTHER SHOW"));
    }

    #[test]
    fn falls_back_to_article_then_body() {
        let article_html =
            "<html><body><div>sidebar</div><article>article 毎週水曜 21:00</article></body></html>";
        let text = to_text(article_html);
        assert!(text.contains("article 毎週水曜 21:00"));
        assert!(!text.contains("sidebar"));

        let body_html = "<html><body><div>body 毎週木曜 20:00</div></body></html>";
        let text = to_text(body_html);
        assert!(text.contains("body 毎週木曜 20:00"));
    }

    #[test]
    fn decodes_entities() {
        let html = "<p>AT&amp;T &#12354;&#x3042; &quot;x&quot; &lt;y&gt; &hellip; &nbsp; end</p>";
        let text = to_text(html);
        assert!(text.contains("AT&T"));
        assert!(text.contains("ああ"));
        assert!(text.contains("\"x\""));
        assert!(text.contains("<y>"));
        assert!(text.contains("..."));
        assert!(text.ends_with("end"));
    }

    #[test]
    fn keeps_unknown_entities() {
        assert_eq!(decode_entities("a &unknown; b & c"), "a &unknown; b & c");
    }

    #[test]
    fn collapses_whitespace_and_limits() {
        let html = "<p>a   b\t\tc</p>";
        assert_eq!(to_text(html), "a b c");
        let multiline = "<p>a</p><p>b</p>";
        assert_eq!(to_text(multiline), "a\nb");
        let long = format!("<p>{}</p>", "x".repeat(500));
        let limited = to_text_limited(&long, 10);
        assert_eq!(limited.chars().count(), 10);
    }

    #[test]
    fn keeps_schedule_rows_on_one_line() {
        let html = r#"<table>
            <tr><td>作品A</td><td>毎週土曜 23:30</td></tr>
            <tr><td>作品B</td><td>毎週日曜 01:00</td></tr>
        </table>"#;
        let text = to_text(html);
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 2, "rows must stay separate: {text:?}");
        assert!(lines[0].contains("作品A"));
        assert!(lines[0].contains("23:30"));
        assert!(lines[1].contains("作品B"));
    }

    #[test]
    fn handles_empty_and_garbage() {
        assert_eq!(to_text(""), "");
        assert_eq!(to_text("   "), "");
        assert_eq!(to_text("plain text only"), "plain text only");
    }

    #[test]
    fn extracts_dense_content_without_main_wrapper() {
        let filler = "放送スケジュールや公式情報を掲載しています。".repeat(6);
        let html = format!(
            r#"<html><body>
            <div class="sidebar"><a href="/list">今期アニメ一覧</a><a href="/news">ニュース</a></div>
            <div class="entry-content"><h1>作品A</h1><p>{filler}</p>
            <p>毎週土曜 23:30 放送</p><p>{filler}</p></div>
            <div class="footer-links"><a href="/about">サイトについて</a></div>
            </body></html>"#
        );
        let text = to_text(&html);
        assert!(text.contains("毎週土曜 23:30"), "text: {text}");
        assert!(text.contains("作品A"));
        assert!(!text.contains("今期アニメ一覧"), "sidebar leaked: {text}");
        assert!(!text.contains("サイトについて"), "footer leaked: {text}");
    }

    #[test]
    fn descends_nested_wrappers_to_the_content_block() {
        let filler = "番組の公式サイトでは出演者や各話の情報を紹介しています。".repeat(5);
        let html = format!(
            r#"<html><body><div id="page"><div class="layout">
            <div class="sidebar-menu"><a href="/a">おすすめ作品A</a><a href="/b">おすすめ作品B</a></div>
            <div class="main-content"><p>{filler}</p><p>毎週火曜 22:00 より放送</p></div>
            </div></div></body></html>"#
        );
        let text = to_text(&html);
        assert!(text.contains("毎週火曜 22:00"), "text: {text}");
        assert!(!text.contains("おすすめ作品A"), "menu leaked: {text}");
    }

    #[test]
    fn keeps_schedule_table_without_main_wrapper() {
        let html = r#"<html><body>
            <div class="sidebar"><a href="/x">他作品の一覧</a></div>
            <div class="schedule-content"><table>
            <tr><th>作品名</th><th>放送日時</th></tr>
            <tr><td>作品A</td><td>毎週月曜 20:00</td></tr>
            <tr><td>作品B</td><td>毎週火曜 21:30</td></tr>
            <tr><td>作品C</td><td>毎週水曜 22:00</td></tr>
            <tr><td>作品D</td><td>毎週木曜 23:00</td></tr>
            </table></div></body></html>"#;
        let text = to_text(html);
        let lines: Vec<&str> = text.lines().collect();
        assert!(text.contains("毎週月曜 20:00"), "text: {text}");
        assert!(text.contains("毎週木曜 23:00"), "text: {text}");
        assert!(lines
            .iter()
            .any(|line| line.contains("作品A") && line.contains("20:00")));
        assert!(!text.contains("他作品の一覧"), "sidebar leaked: {text}");
    }

    #[test]
    fn falls_back_to_body_when_no_block_dominates() {
        let html = "<html><body><div>短い</div><div>別の本文 毎週金曜 19:00</div></body></html>";
        let text = to_text(html);
        assert!(text.contains("短い"), "text: {text}");
        assert!(text.contains("別の本文 毎週金曜 19:00"), "text: {text}");
    }
}
