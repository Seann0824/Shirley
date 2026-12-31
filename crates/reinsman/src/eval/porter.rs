//! Porter stemmer, ported from `nltk.stem.PorterStemmer` (default `NLTK_EXTENSIONS` mode).
//!
//! The official LoCoMo `task_eval/evaluation.py::f1_score` stems tokens with nltk, so the in-repo
//! copy of the metric has to stem identically or the numbers are not comparable. Only ASCII is
//! stemmed; words carrying non-ASCII characters are returned lowercased and otherwise unchanged
//! (nltk would treat them as unicode letters — LoCoMo answers are ASCII).
//!
//! Parity is checked against nltk by `reinsman-eval porter < file` (one word per line on stdin,
//! stems on stdout): feed it the corpus vocabulary, diff against python's output.

/// nltk's `pool` of irregular forms (last 20 years' worth of bug reports, in its own words).
const IRREGULAR: &[(&str, &str)] = &[
    ("sky", "sky"),
    ("skies", "sky"),
    ("dying", "die"),
    ("lying", "lie"),
    ("tying", "tie"),
    ("news", "news"),
    ("innings", "inning"),
    ("inning", "inning"),
    ("outings", "outing"),
    ("outing", "outing"),
    ("cannings", "canning"),
    ("canning", "canning"),
    ("howe", "howe"),
    ("proceed", "proceed"),
    ("exceed", "exceed"),
    ("succeed", "succeed"),
];

/// Stems one word.
pub fn stem(word: &str) -> String {
    let lower = word.to_lowercase();
    if !lower.is_ascii() {
        return lower;
    }
    if let Some((_, fixed)) = IRREGULAR.iter().find(|(form, _)| *form == lower) {
        return (*fixed).to_owned();
    }
    if lower.len() <= 2 {
        return lower;
    }
    let word = step1a(&lower);
    let word = step1b(&word);
    let word = step1c(&word);
    let word = step2(&word);
    let word = step3(&word);
    let word = step4(&word);
    let word = step5a(&word);
    step5b(&word)
}

fn is_consonant(word: &str, i: usize) -> bool {
    match word.as_bytes()[i] {
        b'a' | b'e' | b'i' | b'o' | b'u' => false,
        b'y' => i == 0 || !is_consonant(word, i - 1),
        _ => true,
    }
}

/// Number of vowel-consonant sequences in `word` (Porter's `m`).
fn measure(word: &str) -> usize {
    let mut n = 0;
    let mut seen_vowel = false;
    for i in 0..word.len() {
        if is_consonant(word, i) {
            if seen_vowel {
                n += 1;
                seen_vowel = false;
            }
        } else {
            seen_vowel = true;
        }
    }
    n
}

fn contains_vowel(word: &str) -> bool {
    (0..word.len()).any(|i| !is_consonant(word, i))
}

fn ends_double_consonant(word: &str) -> bool {
    let b = word.as_bytes();
    b.len() >= 2 && b[b.len() - 1] == b[b.len() - 2] && is_consonant(word, b.len() - 1)
}

/// Porter's `*o` condition: ends consonant-vowel-consonant, the last consonant not w/x/y.
fn ends_cvc(word: &str) -> bool {
    let n = word.len();
    if n >= 3 {
        let last = word.as_bytes()[n - 1];
        return is_consonant(word, n - 3)
            && !is_consonant(word, n - 2)
            && is_consonant(word, n - 1)
            && !matches!(last, b'w' | b'x' | b'y');
    }
    // NLTK extension: a two-letter vowel+consonant stem also counts.
    n == 2 && !is_consonant(word, 0) && is_consonant(word, 1)
}

type Cond<'c> = Option<&'c dyn Fn(&str) -> bool>;

fn positive_measure(stem: &str) -> bool {
    measure(stem) > 0
}

/// nltk's `_apply_rule_list`: the **first** rule whose suffix matches (and whose condition holds)
/// decides the result; a matched rule whose condition fails returns the word unchanged.
fn apply_rules(word: &str, rules: &[(&str, &str, Cond<'_>)]) -> String {
    for (suffix, replacement, cond) in rules {
        if *suffix == "*d" {
            if ends_double_consonant(word) {
                let stem = &word[..word.len() - 2];
                if cond.is_none_or(|f| f(stem)) {
                    return format!("{stem}{replacement}");
                }
                return word.to_owned();
            }
            continue;
        }
        if let Some(stem) = word.strip_suffix(suffix) {
            if cond.is_none_or(|f| f(stem)) {
                return format!("{stem}{replacement}");
            }
            return word.to_owned();
        }
    }
    word.to_owned()
}

fn step1a(word: &str) -> String {
    if word.ends_with("ies") && word.len() == 4 {
        return format!("{}ie", &word[..1]);
    }
    apply_rules(
        word,
        &[
            ("sses", "ss", None),
            ("ies", "i", None),
            ("ss", "ss", None),
            ("s", "", None),
        ],
    )
}

fn step1b(word: &str) -> String {
    if let Some(stem) = word.strip_suffix("ied") {
        return if word.len() == 4 {
            format!("{stem}ie")
        } else {
            format!("{stem}i")
        };
    }
    if let Some(stem) = word.strip_suffix("eed") {
        return if measure(stem) > 0 {
            format!("{stem}ee")
        } else {
            word.to_owned()
        };
    }
    let mut intermediate: Option<&str> = None;
    for suffix in ["ed", "ing"] {
        if let Some(stem) = word
            .strip_suffix(suffix)
            .filter(|stem| contains_vowel(stem))
        {
            intermediate = Some(stem);
            break;
        }
    }
    let Some(stem) = intermediate else {
        return word.to_owned();
    };
    let last = stem.as_bytes()[stem.len() - 1] as char;
    let undouble = move |_: &str| !matches!(last, 'l' | 's' | 'z');
    let add_e = |s: &str| measure(s) == 1 && ends_cvc(s);
    apply_rules(
        stem,
        &[
            ("at", "ate", None),
            ("bl", "ble", None),
            ("iz", "ize", None),
            ("*d", &last.to_string(), Some(&undouble)),
            ("", "e", Some(&add_e)),
        ],
    )
}

fn step1c(word: &str) -> String {
    let y_after_consonant = |stem: &str| stem.len() > 1 && is_consonant(stem, stem.len() - 1);
    apply_rules(word, &[("y", "i", Some(&y_after_consonant))])
}

fn step2(word: &str) -> String {
    if let Some(stem) = word.strip_suffix("alli").filter(|stem| measure(stem) > 0) {
        return step2(&format!("{stem}al"));
    }
    // nltk's `logi` rule tests the measure of `word[:-3]`, not of the stripped stem.
    let logi_hit = word.strip_suffix("ogi").is_some_and(|s| measure(s) > 0);
    let logi = move |_: &str| logi_hit;
    let p: Cond<'_> = Some(&positive_measure);
    apply_rules(
        word,
        &[
            ("ational", "ate", p),
            ("tional", "tion", p),
            ("enci", "ence", p),
            ("anci", "ance", p),
            ("izer", "ize", p),
            ("bli", "ble", p),
            ("alli", "al", p),
            ("entli", "ent", p),
            ("eli", "e", p),
            ("ousli", "ous", p),
            ("ization", "ize", p),
            ("ation", "ate", p),
            ("ator", "ate", p),
            ("alism", "al", p),
            ("iveness", "ive", p),
            ("fulness", "ful", p),
            ("ousness", "ous", p),
            ("aliti", "al", p),
            ("iviti", "ive", p),
            ("biliti", "ble", p),
            ("fulli", "ful", p),
            ("logi", "log", Some(&logi)),
        ],
    )
}

fn step3(word: &str) -> String {
    let p: Cond<'_> = Some(&positive_measure);
    apply_rules(
        word,
        &[
            ("icate", "ic", p),
            ("ative", "", p),
            ("alize", "al", p),
            ("iciti", "ic", p),
            ("ical", "ic", p),
            ("ful", "", p),
            ("ness", "", p),
        ],
    )
}

fn step4(word: &str) -> String {
    let gt1: Cond<'_> = Some(&|stem: &str| measure(stem) > 1);
    let ion = |stem: &str| measure(stem) > 1 && matches!(stem.as_bytes().last(), Some(b's' | b't'));
    apply_rules(
        word,
        &[
            ("al", "", gt1),
            ("ance", "", gt1),
            ("ence", "", gt1),
            ("er", "", gt1),
            ("ic", "", gt1),
            ("able", "", gt1),
            ("ible", "", gt1),
            ("ant", "", gt1),
            ("ement", "", gt1),
            ("ment", "", gt1),
            ("ent", "", gt1),
            ("ion", "", Some(&ion)),
            ("ou", "", gt1),
            ("ism", "", gt1),
            ("ate", "", gt1),
            ("iti", "", gt1),
            ("ous", "", gt1),
            ("ive", "", gt1),
            ("ize", "", gt1),
        ],
    )
}

fn step5a(word: &str) -> String {
    if let Some(stem) = word.strip_suffix('e') {
        let m = measure(stem);
        if m > 1 || (m == 1 && !ends_cvc(stem)) {
            return stem.to_owned();
        }
    }
    word.to_owned()
}

fn step5b(word: &str) -> String {
    let cond = |_: &str| word.strip_suffix('l').is_some_and(|s| measure(s) > 1);
    apply_rules(word, &[("ll", "l", Some(&cond))])
}

#[cfg(test)]
mod tests {
    use super::stem;

    /// Expected values taken from `nltk.stem.PorterStemmer().stem(...)` (3.9.x, default mode).
    #[test]
    fn matches_nltk_reference_stems() {
        let cases = [
            ("running", "run"),
            ("national", "nation"),
            ("happiness", "happi"),
            ("rational", "ration"),
            ("relational", "relat"),
            ("ponies", "poni"),
            ("caresses", "caress"),
            ("cats", "cat"),
            ("agreed", "agre"),
            ("plastered", "plaster"),
            ("motoring", "motor"),
            ("conflated", "conflat"),
            ("troubled", "troubl"),
            ("sized", "size"),
            ("hopping", "hop"),
            ("tanned", "tan"),
            ("falling", "fall"),
            ("hissing", "hiss"),
            ("fizzed", "fizz"),
            ("failing", "fail"),
            ("skies", "sky"),
            ("dying", "die"),
            ("news", "news"),
            ("inning", "inning"),
            ("generalization", "gener"),
            ("oscillators", "oscil"),
        ];
        for (word, expected) in cases {
            assert_eq!(stem(word), expected, "stem({word})");
        }
    }

    #[test]
    fn short_and_non_ascii_words_pass_through() {
        assert_eq!(stem("is"), "is");
        assert_eq!(stem("AN"), "an");
        assert_eq!(stem("café"), "café");
    }
}
