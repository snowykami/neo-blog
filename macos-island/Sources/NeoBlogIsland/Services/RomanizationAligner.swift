import Foundation

/// 独立播放模式逐字/逐音节音译对齐引擎：
/// 1:1 对齐 `web/src/lib/lyrics/romanization.ts`、`lyric-pronunciation.ts`、`ruby-layout.ts` 与 `desktop-island-bridge.tsx`
enum RomanizationAligner {
    struct TimedSpan: Equatable, Sendable {
        let text: String
        let start: Double
        let end: Double
    }

    private struct TokenChar {
        let raw: Character
        let folded: [Character]
    }

    private struct Token {
        let text: String
        let chars: [TokenChar]
        let letters: [Character]
    }

    private static let macrons: [Character: String] = [
        "ā": "aa", "â": "aa",
        "ī": "ii", "î": "ii",
        "ū": "uu", "û": "uu",
        "ē": "ee", "ê": "ee",
        "ō": "ou", "ô": "ou"
    ]

    private static let vowels: Set<Character> = ["a", "i", "u", "e", "o"]
    private static let vowelsOrNM: Set<Character> = ["a", "i", "u", "e", "o", "n", "m"]
    private static let smallKanaSet: Set<Character> = [
        "ゃ", "ゅ", "ょ", "ぁ", "ぃ", "ぅ", "ぇ", "ぉ", "ゎ",
        "ャ", "ュ", "ョ", "ァ", "ィ", "ゥ", "ェ", "ォ", "ヮ"
    ]
    private static let sokuonSet: Set<Character> = ["っ", "ッ"]
    private static let longMarkSet: Set<Character> = ["ー", "〜", "~"]

    private static let maxStrayLetters = 2
    private static let maxLettersPerHan = 8
    private static let maxDPStates = 80_000
    private static let maxDPSteps = 512
    private static let timedMatchWindowMs = 150.0

    // MARK: - 出口净化（对齐 ruby-layout.ts rubyText + desktop-island-bridge.tsx L209-216）

    /// 剥离音译片段首尾空白、标点与符号（豁免台湾注音轻声点 `˙` U+02D9），过滤纯标点空段
    static func rubyText(_ raw: String) -> String {
        var scalars = Substring(raw).unicodeScalars
        while let first = scalars.first, isEdgeStrippableScalar(first) {
            scalars.removeFirst()
        }
        while let last = scalars.last, isEdgeStrippableScalar(last) {
            scalars.removeLast()
        }
        return String(scalars)
    }

    static func sanitizeForPayload(_ items: [LyricRomanWordPayload]) -> [LyricRomanWordPayload] {
        items.compactMap { rw in
            let cleaned = rubyText(rw.text)
            guard !cleaned.isEmpty else { return nil }
            return LyricRomanWordPayload(text: cleaned, start: rw.start, end: rw.end, word: rw.word)
        }
    }

    /// 为逐字歌词包中尚无 `romanizationWords` 的行补齐启发式逐音节对齐（用于离线缓存快照升级等场景）
    static func withRomanizationWords(_ bundle: LyricsBundlePayload) -> LyricsBundlePayload {
        guard bundle.wordSynced, !bundle.lines.isEmpty else { return bundle }
        var changed = false
        let updatedLines = bundle.lines.map { line -> LyricLinePayload in
            guard line.romanizationWords.isEmpty,
                  let roma = line.romanization,
                  !roma.isEmpty,
                  let aligned = buildRomanWordsFromAiTokens(words: line.words, tokens: nil, fallbackPronunciation: roma) else {
                return line
            }
            let sanitized = sanitizeForPayload(aligned)
            guard !sanitized.isEmpty else { return line }
            changed = true
            return LyricLinePayload(
                start: line.start,
                end: line.end,
                isDuet: line.isDuet,
                isBackground: line.isBackground,
                align: line.align,
                owner: line.owner,
                paragraphStart: line.paragraphStart,
                backgroundPosition: line.backgroundPosition,
                chorusStart: line.chorusStart,
                edgeColors: line.edgeColors,
                singerName: line.singerName,
                singerBaseName: line.singerBaseName,
                singerDotOnly: line.singerDotOnly,
                translation: line.translation,
                secondaryTranslation: line.secondaryTranslation,
                romanization: line.romanization,
                romanizationWords: sanitized,
                moodHex: line.moodHex,
                scene: line.scene,
                sceneColorHex: line.sceneColorHex,
                sceneLines: line.sceneLines,
                words: line.words,
                emphasis: line.emphasis
            )
        }
        guard changed else { return bundle }
        return LyricsBundlePayload(
            source: bundle.source,
            sourceName: bundle.sourceName,
            font: bundle.font,
            motion: bundle.motion,
            wordSynced: bundle.wordSynced,
            instrumental: bundle.instrumental,
            spotlights: bundle.spotlights,
            sprites: bundle.sprites,
            intro: bundle.intro,
            outro: bundle.outro,
            notes: bundle.notes,
            interludes: bundle.interludes,
            lines: updatedLines
        )
    }

    // MARK: - 四条核心对齐管线

    /// 1. 整行纯文本音译 -> 原文音节对齐（DP 全局最优日文对齐 / 纯中文单字 1:1 配对；对不齐时宁缺勿错返回 nil）
    static func alignRomanization(_ romanization: String, words: [LyricWordPayload]) -> [LyricRomanWordPayload]? {
        let rawTokens = romanization
            .components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }
            .map(toToken)
        guard !words.isEmpty, rawTokens.contains(where: { !$0.letters.isEmpty }) else {
            return nil
        }
        if let paired = pairPerCharacter(tokens: rawTokens, words: words) {
            return paired
        }
        let joinedWords = words.map(\.text).joined()
        guard joinedWords.contains(where: isKanaCharacter) else {
            return nil
        }
        var letters: [Character] = []
        var tokenEnds: Set<Int> = []
        for token in rawTokens {
            letters.append(contentsOf: token.letters)
            if !token.letters.isEmpty {
                tokenEnds.insert(letters.count)
            }
        }
        let hasKatakana = words.contains { isKatakanaOnlyString(stripNonWordChars($0.text)) }
        let owners = assignLettersDP(letters: letters, words: words, tokenEnds: tokenEnds, allowKatakanaWildcard: false)
            ?? (hasKatakana ? assignLettersDP(letters: letters, words: words, tokenEnds: tokenEnds, allowKatakanaWildcard: true) : nil)
        guard let owners else {
            return nil
        }
        return build(tokens: rawTokens, ownerOfLetter: owners, words: words)
    }

    /// 2. 来源自带逐音节时间的音译（QQ 音乐 QRC / 酷狗 KRC）：时间窗 + 假名读音校验归属，再合并孤立促音段
    static func romanWordsFromTimed(_ items: [TimedSpan], words: [LyricWordPayload]) -> [LyricRomanWordPayload]? {
        let timed = items.filter { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && $0.end > $0.start }
        guard !timed.isEmpty, !words.isEmpty else { return nil }

        let specs = buildWordSpecs(words, allowKatakanaWildcard: false)
        var matchedAnchorWords: Set<Int> = []
        var lastMatchedWord = -1

        let mapped: [LyricRomanWordPayload] = timed.enumerated().map { itemIdx, item in
            var defaultWord = 0
            var wi = 0
            while wi < words.count && words[wi].start <= item.start + 20.0 {
                defaultWord = wi
                wi += 1
            }

            let itemFolded = fold(item.text)
            if !itemFolded.isEmpty {
                var bestIdx = -1
                var bestDist = Double.infinity
                let startI = max(0, lastMatchedWord)
                for i in startI..<words.count {
                    if matchedAnchorWords.contains(i) { continue }
                    let dist = abs(words[i].start - item.start)
                    if dist > timedMatchWindowMs { continue }
                    let spec = specs[i]
                    if spec.kind != .anchor || !spec.variants.contains(itemFolded) { continue }
                    if i > defaultWord {
                        let defWord = words[defaultWord]
                        let insideDefault = item.start >= defWord.start - 20.0 && item.end <= min(defWord.end, words[i].start) + 20.0
                        if insideDefault && !matchedAnchorWords.contains(defaultWord) {
                            continue
                        }
                        if itemIdx + 1 < timed.count {
                            let nextItem = timed[itemIdx + 1]
                            let nextFolded = fold(nextItem.text)
                            if !nextFolded.isEmpty && spec.variants.contains(nextFolded) && abs(words[i].start - nextItem.start) < dist {
                                continue
                            }
                        }
                    }
                    if dist < bestDist {
                        bestIdx = i
                        bestDist = dist
                    }
                }
                if bestIdx >= 0 {
                    lastMatchedWord = bestIdx
                    matchedAnchorWords.insert(bestIdx)
                    return LyricRomanWordPayload(text: item.text, start: item.start, end: item.end, word: bestIdx)
                }
            }

            var wordIdx = defaultWord
            if matchedAnchorWords.contains(wordIdx),
               wordIdx + 1 < words.count,
               abs(words[wordIdx + 1].start - item.start) <= timedMatchWindowMs,
               abs(words[wordIdx + 1].start - item.start) < abs(words[wordIdx].start - item.start) {
                wordIdx += 1
            }
            if wordIdx > lastMatchedWord {
                lastMatchedWord = wordIdx
            }
            return LyricRomanWordPayload(text: item.text, start: item.start, end: item.end, word: wordIdx)
        }
        return normalizeSokuonParts(mapped, words: words)
    }

    /// 3. TTML 带时间的音译分段（`<transliteration>` / `<span ttm:role="x-roman">` 子 span）：多音拍按字母权重均分时长
    static func romanWordsFromSpans(_ spans: [TimedSpan], words: [LyricWordPayload]) -> [LyricRomanWordPayload]? {
        guard !spans.isEmpty, !words.isEmpty else { return nil }
        var result: [LyricRomanWordPayload] = []
        for span in spans {
            var wordIdx = 0
            var i = 0
            while i < words.count && words[i].start <= span.start + 20.0 {
                wordIdx = i
                i += 1
            }
            let morae = span.text
                .components(separatedBy: .whitespacesAndNewlines)
                .filter { !$0.isEmpty }
            guard !morae.isEmpty else { continue }
            let pieces = splitTime(texts: morae, wordIndex: wordIdx, start: span.start, end: span.end)
            result.append(contentsOf: pieces)
        }
        return result.isEmpty ? nil : normalizeSokuonParts(result, words: words)
    }

    /// 4. 后端 AI 注音 `tokens` 数组及回退对齐（1:1 对齐 `lyric-pronunciation.ts` `buildRomanWordsFromAiTokens`）
    static func buildRomanWordsFromAiTokens(
        words: [LyricWordPayload],
        tokens: [String]?,
        fallbackPronunciation: String?
    ) -> [LyricRomanWordPayload]? {
        guard !words.isEmpty else { return nil }
        let indices = extractPronounceableWordIndices(words)
        guard !indices.isEmpty else { return nil }

        if let tokens, tokens.count == indices.count {
            var pairs: [(wordIdx: Int, text: String)] = []
            for k in 0..<indices.count {
                let cleaned = tokens[k].trimmingCharacters(in: .whitespacesAndNewlines)
                if !cleaned.isEmpty {
                    pairs.append((indices[k], cleaned))
                }
            }
            if !pairs.isEmpty {
                return pairs.enumerated().map { idx, item in
                    let w = words[item.wordIdx]
                    let suffix = idx < pairs.count - 1 ? " " : ""
                    return LyricRomanWordPayload(
                        text: item.text + suffix,
                        start: w.start,
                        end: w.end,
                        word: item.wordIdx
                    )
                }
            }
        }

        guard let fallback = fallbackPronunciation?.trimmingCharacters(in: .whitespacesAndNewlines),
              !fallback.isEmpty else {
            return nil
        }

        let parts = fallback.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }
        if !parts.isEmpty {
            if parts.count == indices.count {
                return indices.enumerated().map { k, wordIdx in
                    let w = words[wordIdx]
                    let suffix = k < indices.count - 1 ? " " : ""
                    return LyricRomanWordPayload(
                        text: parts[k] + suffix,
                        start: w.start,
                        end: w.end,
                        word: wordIdx
                    )
                }
            }

            let allPureHan = indices.allSatisfy { idx in
                let t = words[idx].text.trimmingCharacters(in: .whitespacesAndNewlines)
                return !t.isEmpty && t.unicodeScalars.allSatisfy(isHanScalar)
            }
            if allPureHan {
                var totalHan = 0
                let hanCounts: [Int] = indices.map { idx in
                    let t = words[idx].text.trimmingCharacters(in: .whitespacesAndNewlines)
                    let c = t.unicodeScalars.filter(isHanScalar).count
                    totalHan += c
                    return c
                }
                if totalHan > 0 && totalHan == parts.count {
                    var spans: [TimedSpan] = []
                    var cursor = 0
                    for (i, wordIdx) in indices.enumerated() {
                        let w = words[wordIdx]
                        let count = hanCounts[i]
                        let duration = max(1.0, w.end - w.start)
                        for j in 0..<count {
                            let s = w.start + (duration * Double(j) / Double(count)).rounded()
                            let e = w.start + (duration * Double(j + 1) / Double(count)).rounded()
                            spans.append(TimedSpan(text: parts[cursor], start: s, end: max(s + 1.0, e)))
                            cursor += 1
                        }
                    }
                    if let aligned = romanWordsFromSpans(spans, words: words), !aligned.isEmpty {
                        return aligned.enumerated().map { idx, item in
                            let trimmed = item.text.trimmingCharacters(in: .whitespacesAndNewlines)
                            let suffix = idx < aligned.count - 1 ? " " : ""
                            return LyricRomanWordPayload(
                                text: trimmed + suffix,
                                start: item.start,
                                end: item.end,
                                word: item.word
                            )
                        }
                    }
                }
            }

            if let surfaceAligned = alignWordsBySurfaceWordGroups(words: words, tokens: tokens, fallback: fallback),
               !surfaceAligned.isEmpty {
                return surfaceAligned
            }
        }

        return alignRomanization(fallback, words: words)
    }

    /// 判断相邻两个词元是否同属一个未断开的外语多音节单词内部（1:1 对齐 lyric-player.ts `isIntraWordJoin`）
    static func isIntraWordJoin(prevText: String, curText: String) -> Bool {
        guard !prevText.isEmpty, !curText.isEmpty else { return false }
        // 句末标点随前一个音节换行，与网页歌词分组保持一致。
        if let first = curText.first, "，。！？、：；…）》」』】〕〉”’!?.,:;%)]".contains(first) { return true }
        if let prevLast = prevText.unicodeScalars.last, prevLast.properties.isWhitespace { return false }
        if let curFirst = curText.unicodeScalars.first, curFirst.properties.isWhitespace { return false }
        return !containsCJK(prevText) && !containsCJK(curText)
    }

    private struct SurfaceWordFragment {
        let wordIdx: Int
        let text: String
        let lowerLetters: String
        let weight: Int
        let hasVowel: Bool
    }

    private struct SurfaceWordGroup {
        let joinedText: String
        let fragments: [SurfaceWordFragment]
    }

    private static let silentTailSet: Set<String> = ["e", "es", "s", "x", "z", "t", "d", "p", "ts", "ds"]

    private static func isLiaisonTieScalar(_ u: UnicodeScalar) -> Bool {
        u.value == 0x203F || u.value == 0x0361 || u.value == 0x035C
    }

    private static func isSourceVowelScalar(_ u: UnicodeScalar) -> Bool {
        guard let lower = String(u).lowercased().unicodeScalars.first else { return false }
        switch lower {
        case "a", "e", "i", "o", "u", "y",
             "à", "á", "â", "ã", "ä", "å", "æ",
             "è", "é", "ê", "ë",
             "ì", "í", "î", "ï",
             "ò", "ó", "ô", "õ", "ö", "ø", "œ",
             "ù", "ú", "û", "ü", "ÿ":
            return true
        default:
            return false
        }
    }

    private static func isPhoneticVowelScalar(_ u: UnicodeScalar) -> Bool {
        if isSourceVowelScalar(u) { return true }
        switch u {
        case "ɑ", "ɒ", "ɔ", "ə", "ɚ", "ɛ", "ɜ", "ɝ", "ɪ", "ɨ", "ʊ", "ʉ", "ʌ", "ɯ", "ɤ", "ɐ", "ɶ", "ʏ", "ø", "œ":
            return true
        default:
            return false
        }
    }

    private static func isCombiningOrPhoneticModScalar(_ u: UnicodeScalar) -> Bool {
        switch u.properties.generalCategory {
        case .nonspacingMark, .spacingMark, .enclosingMark:
            return true
        default:
            return u == "ː" || u == "ˑ" || u == "˞" || u == "ʰ" || u == "ʷ" || u == "ʲ"
        }
    }

    private static func stripPronEdgeForAlign(_ raw: String) -> String {
        var scalars = Substring(raw).unicodeScalars
        let isStrip: (UnicodeScalar) -> Bool = { u in
            if u.value == 0x02D9 || u == "ˈ" || u == "ˌ" { return false }
            return isEdgeStrippableScalar(u)
        }
        while let f = scalars.first, isStrip(f) { scalars.removeFirst() }
        while let l = scalars.last, isStrip(l) { scalars.removeLast() }
        return String(scalars)
    }

    private static func unitHasPhoneticVowel(_ text: String) -> Bool {
        text.unicodeScalars.contains(where: isPhoneticVowelScalar)
    }

    private static func endsWithPhoneticVowel(_ text: String) -> Bool {
        var lastBase: UnicodeScalar? = nil
        for u in text.unicodeScalars where !isCombiningOrPhoneticModScalar(u) {
            lastBase = u
        }
        guard let lastBase else { return false }
        return isPhoneticVowelScalar(lastBase)
    }

    private static func splitPhonemeClusters(_ raw: String) -> [String] {
        let scalars = Array(raw.unicodeScalars)
        var clusters: [String] = []
        var prefix = ""
        var i = 0
        while i < scalars.count {
            let u = scalars[i]
            if u == "." || u.properties.isWhitespace {
                i += 1
                continue
            }
            if u == "ˈ" || u == "ˌ" || u == "'" {
                prefix.unicodeScalars.append(u)
                i += 1
                continue
            }
            var cluster = prefix
            prefix = ""
            cluster.unicodeScalars.append(u)
            i += 1
            while i < scalars.count {
                let nu = scalars[i]
                if isCombiningOrPhoneticModScalar(nu) || isLiaisonTieScalar(nu) {
                    cluster.unicodeScalars.append(nu)
                    i += 1
                    if isLiaisonTieScalar(nu) && i < scalars.count {
                        cluster.unicodeScalars.append(scalars[i])
                        i += 1
                    }
                    continue
                }
                break
            }
            clusters.append(cluster)
        }
        if !prefix.isEmpty, !clusters.isEmpty {
            clusters[clusters.count - 1] += prefix
        }
        return clusters
    }

    private static func distributeUnitsAcrossFragments(_ units: [String], frags: [SurfaceWordFragment], sep: String) -> [String] {
        let n = units.count
        let k = frags.count
        let sumW = frags.reduce(0) { $0 + $1.weight }
        let totalW = sumW > 0 ? sumW : k
        var out = Array(repeating: "", count: k)
        var cursor = 0
        var cumW = 0

        func sliceHasVowel(_ from: Int, _ to: Int) -> Bool {
            guard from < to else { return false }
            return units[from..<to].contains(where: unitHasPhoneticVowel)
        }

        for j in 0..<(k - 1) {
            cumW += frags[j].weight
            let maxEnd = n - (k - 1 - j)
            let minEnd = min(cursor + 1, maxEnd)
            let ideal = Int((Double(n * cumW) / Double(totalW)).rounded())
            var end = min(max(ideal, minEnd), maxEnd)

            if sep.isEmpty {
                if !frags[j].hasVowel && !sliceHasVowel(cursor, minEnd) {
                    end = minEnd
                } else {
                    if frags[j].hasVowel && !sliceHasVowel(cursor, end) && end < maxEnd && unitHasPhoneticVowel(units[end]) {
                        end += 1
                    }
                    let remWeight = totalW - cumW
                    if !frags[j + 1].hasVowel && (n - end) < remWeight && end > minEnd && sliceHasVowel(cursor, end - 1) && !unitHasPhoneticVowel(units[end - 1]) {
                        end -= 1
                    }
                    if end > minEnd && units[end - 1].hasPrefix("ˈ") && !unitHasPhoneticVowel(units[end - 1]) && end < maxEnd {
                        if sliceHasVowel(cursor, end - 1) {
                            end -= 1
                        } else {
                            end += 1
                        }
                    }
                }
            }

            out[j] = units[cursor..<end].joined(separator: sep)
            cursor = end
        }
        out[k - 1] = units[cursor...].joined(separator: sep)
        return out
    }

    private static func splitPronUnitAcrossFragments(_ pronUnit: String, frags: [SurfaceWordFragment]) -> [String] {
        let k = frags.count
        guard k > 0 else { return [] }
        if k == 1 {
            return [stripPronEdgeForAlign(pronUnit)]
        }

        if pronUnit.contains(".") {
            let dotParts = pronUnit.split(separator: ".", omittingEmptySubsequences: true)
                .map { stripPronEdgeForAlign(String($0)) }
                .filter { !$0.isEmpty }
            if !dotParts.isEmpty && dotParts.allSatisfy(unitHasPhoneticVowel) {
                if dotParts.count == k {
                    return dotParts
                }
                if dotParts.count > k {
                    return distributeUnitsAcrossFragments(dotParts, frags: frags, sep: ".")
                }
            }
        }

        let cleaned = stripPronEdgeForAlign(pronUnit)
        if k == 2 && frags[0].weight >= 2 && silentTailSet.contains(frags[1].lowerLetters) && endsWithPhoneticVowel(cleaned) {
            return [cleaned, ""]
        }

        let clusters = splitPhonemeClusters(cleaned)
        if clusters.isEmpty {
            return Array(repeating: "", count: k)
        }
        if clusters.count <= k {
            return (0..<k).map { $0 < clusters.count ? clusters[$0] : "" }
        }
        return distributeUnitsAcrossFragments(clusters, frags: frags, sep: "")
    }

    private static func buildSurfaceWordGroups(_ words: [LyricWordPayload]) -> [SurfaceWordGroup] {
        var groups: [SurfaceWordGroup] = []
        var curFrags: [SurfaceWordFragment] = []
        var curJoined = ""
        var prevChunk = ""
        var prevEndedSpace = true

        func flush() {
            if !curFrags.isEmpty {
                groups.append(SurfaceWordGroup(joinedText: curJoined, fragments: curFrags))
                curFrags = []
                curJoined = ""
            }
        }

        for (wordIdx, word) in words.enumerated() {
            let raw = word.text
            if raw.isEmpty { continue }
            if raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                prevEndedSpace = true
                continue
            }

            let scalars = Array(raw.unicodeScalars)
            var idx = 0
            while idx < scalars.count {
                if scalars[idx].properties.isWhitespace {
                    prevEndedSpace = true
                    while idx < scalars.count && scalars[idx].properties.isWhitespace {
                        idx += 1
                    }
                    continue
                }
                let start = idx
                while idx < scalars.count && !scalars[idx].properties.isWhitespace {
                    idx += 1
                }
                var chunkStr = ""
                for u in scalars[start..<idx] {
                    chunkStr.unicodeScalars.append(u)
                }
                let trailSpace = idx < scalars.count && scalars[idx].properties.isWhitespace

                if !hasPronounceableChar(chunkStr) {
                    if trailSpace {
                        prevEndedSpace = true
                    }
                    continue
                }

                let canContinue = !prevEndedSpace && !curFrags.isEmpty && !containsCJK(prevChunk) && !containsCJK(chunkStr)
                if !canContinue {
                    flush()
                }

                var lowerLetters = ""
                var letterCount = 0
                var hasVowel = false
                for ch in chunkStr {
                    let s = String(ch)
                    if hasPronounceableChar(s) {
                        lowerLetters += s.lowercased()
                        letterCount += 1
                        if s.unicodeScalars.contains(where: isSourceVowelScalar) {
                            hasVowel = true
                        }
                    }
                }

                curJoined += chunkStr
                curFrags.append(
                    SurfaceWordFragment(
                        wordIdx: wordIdx,
                        text: chunkStr,
                        lowerLetters: lowerLetters,
                        weight: max(1, letterCount),
                        hasVowel: hasVowel
                    )
                )
                prevChunk = chunkStr
                prevEndedSpace = trailSpace
            }
        }
        flush()
        return groups
    }

    private static func alignWordsBySurfaceWordGroups(
        words: [LyricWordPayload],
        tokens: [String]?,
        fallback: String
    ) -> [LyricRomanWordPayload]? {
        let surfaceWords = buildSurfaceWordGroups(words)
        let target = surfaceWords.count
        guard target > 0 else { return nil }

        let cleanUnits: ([String]) -> [String] = { arr in
            arr.map(stripPronEdgeForAlign).filter { !$0.isEmpty }
        }

        var pronUnits: [String]? = nil
        if let tokens, !tokens.isEmpty {
            let cleaned = cleanUnits(tokens)
            if cleaned.count == target {
                pronUnits = cleaned
            }
        }
        if pronUnits == nil {
            let wsUnits = cleanUnits(fallback.components(separatedBy: .whitespacesAndNewlines))
            if wsUnits.count == target {
                pronUnits = wsUnits
            } else if !wsUnits.isEmpty && wsUnits.count < target && fallback.unicodeScalars.contains(where: isLiaisonTieScalar) {
                var expanded: [String] = []
                for (i, unit) in wsUnits.enumerated() {
                    let curIdx = expanded.count
                    let remFields = wsUnits.count - i - 1
                    let remNeeded = target - curIdx
                    if curIdx < target && remNeeded > remFields + 1 && unit.unicodeScalars.contains(where: isLiaisonTieScalar) && !surfaceWords[curIdx].joinedText.contains("-") {
                        let subParts = unit.unicodeScalars.split(whereSeparator: isLiaisonTieScalar).map { String($0) }
                        for sub in subParts {
                            let c = stripPronEdgeForAlign(sub)
                            if !c.isEmpty {
                                expanded.append(c)
                            }
                        }
                    } else {
                        expanded.append(unit)
                    }
                }
                if expanded.count == target {
                    pronUnits = expanded
                }
            }
        }

        guard let resolvedUnits = pronUnits, resolvedUnits.count == target else {
            return nil
        }

        var byWordIdx: [Int: [String]] = [:]
        for (idx, sw) in surfaceWords.enumerated() {
            let pieces = splitPronUnitAcrossFragments(resolvedUnits[idx], frags: sw.fragments)
            for (fIdx, frag) in sw.fragments.enumerated() where fIdx < pieces.count {
                let piece = pieces[fIdx].trimmingCharacters(in: .whitespacesAndNewlines)
                guard !piece.isEmpty else { continue }
                byWordIdx[frag.wordIdx, default: []].append(piece)
            }
        }

        let sortedKeys = byWordIdx.keys.sorted()
        guard !sortedKeys.isEmpty else { return nil }
        return sortedKeys.enumerated().compactMap { idx, wIdx in
            guard let pieces = byWordIdx[wIdx], !pieces.isEmpty else { return nil }
            let w = words[wIdx]
            let suffix = idx < sortedKeys.count - 1 ? " " : ""
            return LyricRomanWordPayload(
                text: pieces.joined(separator: " ") + suffix,
                start: w.start,
                end: w.end,
                word: wIdx
            )
        }
    }

    static func extractPronounceableWordIndices(_ words: [LyricWordPayload]) -> [Int] {
        words.enumerated().compactMap { idx, w in
            hasPronounceableChar(w.text) ? idx : nil
        }
    }

    // MARK: - 内部字符折叠、假名罗马音转换与音拍分配

    private static func isEdgeStrippableScalar(_ u: UnicodeScalar) -> Bool {
        if u.value == 0x02D9 { return false } // 保留台湾注音轻声点 ˙
        if u.properties.isWhitespace { return true }
        switch u.properties.generalCategory {
        case .connectorPunctuation, .dashPunctuation, .openPunctuation, .closePunctuation,
             .initialPunctuation, .finalPunctuation, .otherPunctuation,
             .mathSymbol, .currencySymbol, .modifierSymbol, .otherSymbol,
             .spaceSeparator, .lineSeparator, .paragraphSeparator:
            return true
        default:
            return false
        }
    }

    private static func hasPronounceableChar(_ text: String) -> Bool {
        text.unicodeScalars.contains { u in
            switch u.properties.generalCategory {
            case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
                 .decimalNumber, .letterNumber, .otherNumber:
                return true
            default:
                return false
            }
        }
    }

    static func isHanScalar(_ u: UnicodeScalar) -> Bool {
        // 叠字符 `々` (U+3005) 与 `〻` (U+303B) 在 JS /\p{Script=Han}/u 中为 true，但 Swift isIdeographic 为 false
        if u.value == 0x3005 || u.value == 0x303B { return true }
        // 排除片假名/平假名长音与叠字符（U+3040..30FF），其余表意汉字按 isIdeographic 判定
        if (0x3040...0x30FF).contains(u.value) { return false }
        return u.properties.isIdeographic
    }

    static func containsCJK(_ text: String) -> Bool {
        text.unicodeScalars.contains { u in
            isHanScalar(u)
                || isKanaScalar(u)
                || (0xAC00...0xD7AF).contains(u.value)
                || (0x1100...0x11FF).contains(u.value)
                || (0x3130...0x318F).contains(u.value)
        }
    }

    static func containsLatinLetter(_ text: String) -> Bool {
        text.unicodeScalars.contains { u in
            (0x0041...0x005A).contains(u.value)
                || (0x0061...0x007A).contains(u.value)
                || (0x00C0...0x024F).contains(u.value)
        }
    }

    private static func hasHan(_ text: String) -> Bool {
        text.unicodeScalars.contains(where: isHanScalar)
    }

    private static func isKanaScalar(_ u: UnicodeScalar) -> Bool {
        let v = u.value
        return (0x3041...0x3096).contains(v)
            || (0x3099...0x309F).contains(v)
            || (0x30A1...0x30FA).contains(v)
            || (0x30FC...0x30FF).contains(v)
            || (0xFF66...0xFF9F).contains(v)
    }

    private static func isKanaCharacter(_ ch: Character) -> Bool {
        ch.unicodeScalars.allSatisfy(isKanaScalar)
    }

    private static func isKanaString(_ text: String) -> Bool {
        !text.isEmpty && text.allSatisfy(isKanaCharacter)
    }

    private static func foldChar(_ ch: Character) -> String {
        let lowerStr = ch.lowercased()
        if lowerStr.count == 1, let first = lowerStr.first, let mac = macrons[first] {
            return mac
        }
        let decomposed = lowerStr.decomposedStringWithCompatibilityMapping
        var out = ""
        for u in decomposed.unicodeScalars {
            let v = u.value
            if (0x61...0x7A).contains(v)
                || (0x30...0x39).contains(v)
                || (0x3100...0x312F).contains(v)
                || (0x31A0...0x31BF).contains(v) {
                out.unicodeScalars.append(u)
            }
        }
        return out
    }

    private static func fold(_ text: String) -> String {
        var out = ""
        for ch in text {
            out += foldChar(ch)
        }
        return out
    }

    private static func toToken(_ text: String) -> Token {
        var chars: [TokenChar] = []
        var letters: [Character] = []
        chars.reserveCapacity(text.count)
        for ch in text {
            let folded = Array(foldChar(ch))
            chars.append(TokenChar(raw: ch, folded: folded))
            letters.append(contentsOf: folded)
        }
        return Token(text: text, chars: chars, letters: letters)
    }

    private static func splitMorae(_ letters: [Character]) -> [[Character]] {
        var result: [[Character]] = []
        var current: [Character] = []
        for i in letters.indices {
            let letter = letters[i]
            let next: Character? = (i + 1 < letters.count) ? letters[i + 1] : nil
            current.append(letter)
            let isVowel = vowels.contains(letter)
            let isStandaloneNOrM = (letter == "n" || letter == "m")
                && current.count == 1
                && (next == nil || (!vowels.contains(next!) && next! != "y"))
            let isGeminateConsonant = (next == letter) && !vowels.contains(letter)
            if isVowel || isStandaloneNOrM || isGeminateConsonant {
                result.append(current)
                current.removeAll(keepingCapacity: true)
            }
        }
        if !current.isEmpty {
            result.append(current)
        }
        return result
    }

    private static func compactMorae(_ letters: [Character]) -> [[Character]] {
        var morae: [[Character]] = []
        for mora in splitMorae(letters) {
            if !morae.isEmpty && mora.count == 1 && !vowelsOrNM.contains(mora[0]) {
                morae[morae.count - 1].append(contentsOf: mora)
            } else {
                morae.append(mora)
            }
        }
        return morae
    }

    private static func shareMorae(_ letters: [Character], count: Int, allowLetterSplit: Bool = false) -> [[Character]]? {
        guard count > 0 else { return nil }
        let morae = compactMorae(letters)
        if morae.count >= count {
            var result: [[Character]] = []
            var index = 0
            for k in 0..<count {
                let remaining = morae.count - index
                let slots = count - k
                let take = (remaining + slots - 1) / slots
                let flat = Array(morae[index..<(index + take)].joined())
                result.append(flat)
                index += take
            }
            return result
        }
        guard allowLetterSplit, letters.count >= count else { return nil }
        var result: [[Character]] = []
        var index = 0
        for k in 0..<count {
            let remaining = letters.count - index
            let slots = count - k
            let take = (remaining + slots - 1) / slots
            result.append(Array(letters[index..<(index + take)]))
            index += take
        }
        return result
    }

    private static func isKatakanaOnlyString(_ text: String) -> Bool {
        guard !text.isEmpty else { return false }
        return text.unicodeScalars.allSatisfy { u in
            let v = u.value
            return (0x30A1...0x30FA).contains(v) || (0x30FC...0x30FF).contains(v) || (0xFF66...0xFF9F).contains(v)
        }
    }

    private static func isSokuonDoubleConsonant(_ prev: Character, _ next: Character) -> Bool {
        guard !vowels.contains(prev) else { return false }
        return prev == next || (prev == "t" && next == "c")
    }

    private static func isSingleAsciiConsonant(_ text: String) -> Bool {
        guard text.count == 1, let ch = text.lowercased().first, let ascii = ch.asciiValue else { return false }
        let isLetter = (0x61...0x7A).contains(ascii)
        return isLetter && !vowels.contains(ch)
    }

    private static func normalizeSokuonParts(_ parts: [LyricRomanWordPayload], words: [LyricWordPayload]) -> [LyricRomanWordPayload] {
        guard parts.count >= 2 else { return parts }
        var out = parts
        for i in 0..<(out.count - 1) {
            let cur = out[i]
            let next = out[i + 1]
            guard cur.word >= 0 && cur.word < words.count else { continue }
            let curWordText = words[cur.word].text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard isAllSokuon(curWordText) else { continue }
            let curClean = fold(cur.text)
            let nextClean = fold(next.text)
            guard isSingleAsciiConsonant(curClean), let c0 = curClean.first, let n0 = nextClean.first else { continue }
            if next.word == cur.word + 1 && isSokuonDoubleConsonant(c0, n0) {
                out[i] = LyricRomanWordPayload(
                    text: cur.text.trimmingCharacters(in: .whitespacesAndNewlines),
                    start: cur.start,
                    end: cur.end,
                    word: next.word
                )
            }
        }
        return out
    }

    private static func isAllSokuon(_ text: String) -> Bool {
        !text.isEmpty && text.allSatisfy(sokuonSet.contains)
    }

    private static func hasTrailingSokuon(_ text: String) -> Bool {
        guard let last = text.last else { return false }
        return sokuonSet.contains(last)
    }

    private static func isAllLongMark(_ text: String) -> Bool {
        !text.isEmpty && text.allSatisfy(longMarkSet.contains)
    }

    /// 剥离词元中的空白与标点/符号，保留字母、汉字、假名、数字与日文长音符（ー/〜/~）
    private static func stripNonWordChars(_ text: String) -> String {
        var out = ""
        out.unicodeScalars.reserveCapacity(text.unicodeScalars.count)
        for u in text.unicodeScalars {
            if u.value == 0x30FC || u.value == 0x301C || u.value == 0x007E {
                out.unicodeScalars.append(u)
                continue
            }
            if u.properties.isWhitespace { continue }
            switch u.properties.generalCategory {
            case .connectorPunctuation, .dashPunctuation, .openPunctuation, .closePunctuation,
                 .initialPunctuation, .finalPunctuation, .otherPunctuation,
                 .mathSymbol, .currencySymbol, .modifierSymbol, .otherSymbol:
                continue
            default:
                out.unicodeScalars.append(u)
            }
        }
        return out
    }

    private static func containsAsciiAlnum(_ text: String) -> Bool {
        text.unicodeScalars.contains { u in
            (0x61...0x7A).contains(u.value) || (0x30...0x39).contains(u.value)
        }
    }

    static func containsKana(_ text: String) -> Bool {
        text.unicodeScalars.contains(where: isKanaScalar)
    }

    private static func isKanaOrLongMarkString(_ text: String) -> Bool {
        !text.isEmpty && text.allSatisfy { isKanaCharacter($0) || longMarkSet.contains($0) }
    }

    private static let loanwordDigraphReadings: [String: String] = [
        "てぃ": "ti", "ティ": "ti", "てゅ": "tyu", "テュ": "tyu",
        "でぃ": "di", "ディ": "di", "でゅ": "dyu", "デュ": "dyu",
        "とぅ": "tu", "トゥ": "tu", "どぅ": "du", "ドゥ": "du",
        "うぃ": "wi", "ウィ": "wi", "うぇ": "we", "ウェ": "we", "うぉ": "wo", "ウォ": "wo",
        "ふぁ": "fa", "ファ": "fa", "ふぃ": "fi", "フィ": "fi", "ふぇ": "fe", "フェ": "fe", "ふぉ": "fo", "フォ": "fo",
        "ゔぁ": "va", "ヴァ": "va", "ゔぃ": "vi", "ヴィ": "vi", "ゔぇ": "ve", "ヴェ": "ve", "ゔぉ": "vo", "ヴォ": "vo",
        "つぁ": "tsa", "ツァ": "tsa", "つぃ": "tsi", "ツィ": "tsi", "つぇ": "tse", "ツェ": "tse", "つぉ": "tso", "ツォ": "tso"
    ]

    private static func isJapaneseMoraBareToken(_ raw: String) -> Bool {
        let bare = rubyText(raw)
        guard !bare.isEmpty else { return false }
        let scalars = Array(bare.unicodeScalars)
        guard scalars.allSatisfy({ (0x41...0x5A).contains($0.value) || (0x61...0x7A).contains($0.value) }) else {
            return false
        }
        let lower = Array(bare.lowercased())
        if lower.count == 1 {
            return vowels.contains(lower[0]) || lower[0] == "n" || lower[0] == "m"
        }
        guard lower.count <= 3, let last = lower.last, vowels.contains(last) else { return false }
        for ch in lower.dropLast() {
            if vowels.contains(ch) { return false }
        }
        return true
    }

    private static func kanaUnitVariants(_ unit: String, isTrailingOrSingle: Bool) -> [String] {
        let loanword = loanwordDigraphReadings[unit]
        let base = loanword ?? fold(kanaToRomaji(unit))
        guard !base.isEmpty else { return [] }
        // 保序数组 + Set 去重，保证标准 Hepburn 始终位于首位，避免 24 上限截断非确定性
        var ordered: [String] = []
        var seen: Set<String> = []
        func appendUnique(_ v: String) {
            if !v.isEmpty && seen.insert(v).inserted {
                ordered.append(v)
            }
        }
        appendUnique(base)
        // 小假名组合补充拆读形式（如 とぅ→tou、ウォ→uo、ぎゃ→giya）
        let unitChars = Array(unit)
        if unitChars.count == 2 && smallKanaSet.contains(unitChars[1]) {
            let splitReading = fold(kanaToRomaji(String(unitChars[0]))) + fold(kanaToRomaji(String(unitChars[1])))
            appendUnique(splitReading)
            // 外来语二合假名（如 でぃ/ディ、とぅ/トゥ）仅保留自身合读与拆读，不经 extraMap["di"] 误派生 ji/zi
            if let loanword {
                if loanword == "wo" { appendUnique("o") }
                return ordered
            }
        }
        if isTrailingOrSingle {
            if unit == "は" { appendUnique("wa") }
            if unit == "へ" { appendUnique("e") }
            if unit == "を" { appendUnique("o") }
        }
        if unit == "ん" || unit == "ン" {
            appendUnique("n")
            appendUnique("m")
        }
        let extraMap: [String: [String]] = [
            "shi": ["si"],
            "chi": ["ti"],
            "tsu": ["tu"],
            "fu": ["hu"],
            "ji": ["zi", "di"],
            "zu": ["du", "dzu"],
            "di": ["ji", "zi"],
            "du": ["zu", "dzu"],
            "wo": ["o"],
            "sha": ["sya"], "shu": ["syu"], "sho": ["syo"],
            "cha": ["tya", "cya"], "chu": ["tyu", "cyu"], "cho": ["tyo", "cyo"],
            "ja": ["jya", "zya"], "ju": ["jyu", "zyu"], "jo": ["jyo", "zyo"]
        ]
        for v in ordered {
            if let extras = extraMap[v] {
                for e in extras { appendUnique(e) }
            }
        }
        return ordered
    }

    private static func buildKanaVariants(_ text: String) -> [String] {
        let chars = Array(text)
        var units: [(text: String, sokuonBefore: Bool)] = []
        var pendingSokuon = false
        var i = 0
        while i < chars.count {
            let ch = chars[i]
            if sokuonSet.contains(ch) {
                pendingSokuon = true
                i += 1
                continue
            }
            if longMarkSet.contains(ch) {
                if !units.isEmpty { units.append((String(ch), false)) }
                pendingSokuon = false
                i += 1
                continue
            }
            if i + 1 < chars.count && smallKanaSet.contains(chars[i + 1]) && isKanaCharacter(ch) {
                units.append((String([ch, chars[i + 1]]), pendingSokuon))
                pendingSokuon = false
                i += 2
                continue
            }
            units.append((String(ch), pendingSokuon))
            pendingSokuon = false
            i += 1
        }
        guard !units.isEmpty else { return [] }

        var combos: [String] = [""]
        for (uIdx, unitInfo) in units.enumerated() {
            let unit = unitInfo.text
            if isAllLongMark(unit) {
                var nextCombos: [String] = []
                var seen: Set<String> = []
                for prefix in combos {
                    if seen.insert(prefix).inserted { nextCombos.append(prefix) }
                    if let lastCh = prefix.last, vowels.contains(lastCh) {
                        let elongated = prefix + String(lastCh)
                        if seen.insert(elongated).inserted { nextCombos.append(elongated) }
                    }
                    if nextCombos.count >= 24 { break }
                }
                combos = nextCombos
                continue
            }
            let rawOptions = kanaUnitVariants(unit, isTrailingOrSingle: uIdx == units.count - 1)
            if rawOptions.isEmpty { continue }
            var options: [String] = []
            var optSeen: Set<String> = []
            for opt in rawOptions {
                if unitInfo.sokuonBefore, let first = opt.first, !vowels.contains(first) {
                    let doubled = String(first) + opt
                    if optSeen.insert(doubled).inserted { options.append(doubled) }
                    if first == "c" {
                        let tch = "t" + opt
                        if optSeen.insert(tch).inserted { options.append(tch) }
                    }
                } else if optSeen.insert(opt).inserted {
                    options.append(opt)
                }
            }
            var nextCombos: [String] = []
            outer: for prefix in combos {
                for opt in options {
                    nextCombos.append(prefix + opt)
                    if nextCombos.count >= 24 { break outer }
                }
            }
            combos = nextCombos
        }

        var expanded: Set<String> = Set(combos)
        for v in combos {
            if v.contains("ou") {
                expanded.insert(v.replacingOccurrences(of: "ou", with: "o"))
                expanded.insert(v.replacingOccurrences(of: "ou", with: "oo"))
            }
            if v.contains("oo") {
                expanded.insert(v.replacingOccurrences(of: "oo", with: "ou"))
                expanded.insert(v.replacingOccurrences(of: "oo", with: "o"))
            }
            if v.contains("ei") {
                expanded.insert(v.replacingOccurrences(of: "ei", with: "ee"))
                expanded.insert(v.replacingOccurrences(of: "ei", with: "e"))
            }
            if v.contains("uu") {
                expanded.insert(v.replacingOccurrences(of: "uu", with: "u"))
            }
        }
        return expanded.filter { !$0.isEmpty }.sorted {
            $0.count != $1.count ? $0.count > $1.count : $0 < $1
        }
    }

    private enum WordSpecKind {
        case skip
        case wild
        case anchor
        case optionalLong
        case optionalLatin
    }

    private struct RawSpec {
        var kind: WordSpecKind
        var variants: [String]
        var precededBySokuon: Bool
        var allowLetterSplit: Bool = false
        var charWeight: Int = 1
    }

    private static func buildWordSpecs(_ words: [LyricWordPayload], allowKatakanaWildcard: Bool) -> [RawSpec] {
        let texts = words.map { stripNonWordChars($0.text) }
        var specs: [RawSpec] = texts.enumerated().map { i, text in
            let prev = i > 0 ? texts[i - 1] : ""
            let precededBySokuon = !prev.isEmpty && (isAllSokuon(prev) || hasTrailingSokuon(prev))
            let weight = max(1, text.count)
            if text.isEmpty || isAllSokuon(text) {
                return RawSpec(kind: .skip, variants: [], precededBySokuon: precededBySokuon, charWeight: 1)
            }
            if isAllLongMark(text) {
                return RawSpec(kind: .optionalLong, variants: [], precededBySokuon: precededBySokuon, charWeight: 1)
            }
            if hasHan(text) {
                return RawSpec(kind: .wild, variants: [], precededBySokuon: precededBySokuon, charWeight: weight)
            }
            if isKanaOrLongMarkString(text) {
                let variants = buildKanaVariants(text)
                return !variants.isEmpty
                    ? RawSpec(kind: .anchor, variants: variants, precededBySokuon: precededBySokuon, charWeight: weight)
                    : RawSpec(kind: .skip, variants: [], precededBySokuon: precededBySokuon, charWeight: 1)
            }
            let folded = fold(text)
            if containsAsciiAlnum(folded) {
                return RawSpec(kind: .optionalLatin, variants: [folded], precededBySokuon: precededBySokuon, charWeight: weight)
            }
            return RawSpec(kind: .skip, variants: [], precededBySokuon: precededBySokuon, charWeight: 1)
        }

        for i in texts.indices where i > 0 {
            let text = texts[i]
            if text.count == 1, let ch = text.first, smallKanaSet.contains(ch), isKanaString(texts[i - 1]) {
                specs[i - 1] = RawSpec(
                    kind: .anchor,
                    variants: buildKanaVariants(texts[i - 1] + text),
                    precededBySokuon: specs[i - 1].precededBySokuon,
                    charWeight: specs[i - 1].charWeight
                )
                specs[i] = RawSpec(kind: .skip, variants: [], precededBySokuon: false, charWeight: 1)
            }
        }

        for i in specs.indices where specs[i].kind == .optionalLong {
            var vowel = ""
            var j = i - 1
            while j >= 0 {
                if specs[j].kind == .skip {
                    j -= 1
                    continue
                }
                if specs[j].kind == .anchor, let firstVar = specs[j].variants.first, let lastCh = firstVar.last, vowels.contains(lastCh) {
                    vowel = String(lastCh)
                }
                break
            }
            if !vowel.isEmpty {
                specs[i].variants = [vowel]
            } else {
                specs[i].kind = .skip
            }
        }

        if allowKatakanaWildcard {
            var i = 0
            while i < texts.count {
                if texts[i].isEmpty || !isKatakanaOnlyString(texts[i]) {
                    i += 1
                    continue
                }
                var j = i
                var charLen = 0
                while j < texts.count && !texts[j].isEmpty && isKatakanaOnlyString(texts[j]) {
                    charLen += texts[j].count
                    j += 1
                }
                if charLen >= 2 {
                    for k in i..<j {
                        if !isAllSokuon(texts[k]) {
                            specs[k] = RawSpec(kind: .wild, variants: [], precededBySokuon: specs[k].precededBySokuon, allowLetterSplit: true, charWeight: specs[k].charWeight)
                        }
                    }
                }
                i = j
            }
        }

        return specs
    }

    private enum DPStep {
        case wild(wordIndices: [Int], allowLetterSplit: Bool, charWeight: Int)
        case anchor(wordIndex: Int, variants: [[Character]], precededBySokuon: Bool)
        case optional(wordIndex: Int, variants: [[Character]], skipCost: Double)
    }

    private struct DPTransition {
        let nextPos: Int
        let matchStart: Int
        let skipped: Bool
    }

    private static func matchesAt(_ letters: [Character], at: Int, candidate: [Character]) -> Bool {
        guard at + candidate.count <= letters.count else { return false }
        for i in 0..<candidate.count {
            if letters[at + i] != candidate[i] {
                return false
            }
        }
        return true
    }

    private static func assignLettersDP(
        letters: [Character],
        words: [LyricWordPayload],
        tokenEnds: Set<Int>,
        allowKatakanaWildcard: Bool
    ) -> [Int]? {
        let specs = buildWordSpecs(words, allowKatakanaWildcard: allowKatakanaWildcard)
        var steps: [DPStep] = []
        var pendingWild: [Int] = []
        var pendingWildLetterSplit = false
        var pendingWildCharWeight = 0

        func flushWild() {
            if !pendingWild.isEmpty {
                steps.append(.wild(wordIndices: pendingWild, allowLetterSplit: pendingWildLetterSplit, charWeight: pendingWildCharWeight))
                pendingWild.removeAll(keepingCapacity: true)
                pendingWildLetterSplit = false
                pendingWildCharWeight = 0
            }
        }

        for (idx, spec) in specs.enumerated() {
            switch spec.kind {
            case .skip:
                continue
            case .wild:
                if !pendingWild.isEmpty && pendingWildLetterSplit != spec.allowLetterSplit {
                    flushWild()
                }
                pendingWildLetterSplit = spec.allowLetterSplit
                pendingWildCharWeight += spec.charWeight
                pendingWild.append(idx)
            case .anchor:
                flushWild()
                steps.append(.anchor(wordIndex: idx, variants: spec.variants.map(Array.init), precededBySokuon: spec.precededBySokuon))
            case .optionalLong:
                flushWild()
                steps.append(.optional(wordIndex: idx, variants: spec.variants.map(Array.init), skipCost: 1.2))
            case .optionalLatin:
                flushWild()
                steps.append(.optional(wordIndex: idx, variants: spec.variants.map(Array.init), skipCost: 2.5))
            }
        }
        flushWild()
        guard !steps.isEmpty else { return nil }

        let sCount = steps.count
        let lCount = letters.count
        let stride = lCount + 1
        guard sCount <= maxDPSteps, (sCount + 1) * stride <= maxDPStates else { return nil }
        let inf = 1e9
        // 使用 NaN 作为未计算哨兵，避免合法负代价（boundaryBonus < 0）导致缓存未命中退化为指数搜索
        var memo = Array(repeating: Double.nan, count: (sCount + 1) * stride)
        var choice = Array<DPTransition?>(repeating: nil, count: (sCount + 1) * stride)

        func solve(_ si: Int, _ pos: Int) -> Double {
            let key = si * stride + pos
            if !memo[key].isNaN { return memo[key] }

            if si == sCount {
                let remain = lCount - pos
                let res = remain <= maxStrayLetters ? Double(remain) * 4.0 : inf
                memo[key] = res
                return res
            }

            var bestCost = inf
            var bestTrans: DPTransition? = nil

            switch steps[si] {
            case .wild(let wordIndices, let allowLetterSplit, let charWeight):
                let count = wordIndices.count
                let maxLen = min(lCount - pos, max(count * maxLettersPerHan, charWeight * 5))
                if count <= maxLen {
                    for len in count...maxLen {
                        let slice = Array(letters[pos..<(pos + len)])
                        let morae = compactMorae(slice)
                        if !allowLetterSplit && morae.count < count { continue }
                        if allowLetterSplit && slice.count < count { continue }
                        let tailCost = solve(si + 1, pos + len)
                        if tailCost >= inf { continue }
                        let idealMora = max(count * 2, Int((Double(charWeight) * 1.6).rounded()))
                        let moraPenalty = Double(abs(morae.count - idealMora)) * 0.6
                        let rawMorae = splitMorae(slice)
                        let trailingGeminatePenalty: Double = (rawMorae.last?.count == 1 && !vowelsOrNM.contains(rawMorae.last![0])) ? 1.0 : 0.0
                        let boundaryBonus = tokenEnds.contains(pos + len) ? -1.2 : 0.0
                        let total = tailCost + moraPenalty + trailingGeminatePenalty + boundaryBonus
                        if total < bestCost {
                            bestCost = total
                            bestTrans = DPTransition(nextPos: pos + len, matchStart: pos, skipped: false)
                        }
                    }
                }

            case .anchor(_, let variants, let precededBySokuon):
                let maxStray = min(maxStrayLetters, max(0, lCount - 1 - pos))
                if pos < lCount {
                    for stray in 0...maxStray {
                        for variant in variants {
                            if !matchesAt(letters, at: pos + stray, candidate: variant) { continue }
                            let nextPos = pos + stray + variant.count
                            let tailCost = solve(si + 1, nextPos)
                            if tailCost >= inf { continue }
                            let isGeminate = stray == 1
                                && precededBySokuon
                                && isSokuonDoubleConsonant(letters[pos], variant[0])
                            let strayCost = isGeminate ? 0.2 : Double(stray) * 3.5
                            let boundaryBonus = tokenEnds.contains(nextPos) ? -0.2 : 0.0
                            let total = tailCost + strayCost + boundaryBonus
                            if total < bestCost {
                                bestCost = total
                                bestTrans = DPTransition(nextPos: nextPos, matchStart: pos + stray, skipped: false)
                            }
                        }
                    }
                }

            case .optional(_, let variants, let skipCost):
                for variant in variants {
                    if !matchesAt(letters, at: pos, candidate: variant) { continue }
                    let nextPos = pos + variant.count
                    let tailCost = solve(si + 1, nextPos)
                    if tailCost >= inf { continue }
                    let boundaryBonus = tokenEnds.contains(nextPos) ? -0.2 : 0.0
                    let total = tailCost + boundaryBonus
                    if total < bestCost {
                        bestCost = total
                        bestTrans = DPTransition(nextPos: nextPos, matchStart: pos, skipped: false)
                    }
                }
                let skipTail = solve(si + 1, pos)
                if skipTail < inf {
                    let total = skipTail + skipCost
                    if total < bestCost {
                        bestCost = total
                        bestTrans = DPTransition(nextPos: pos, matchStart: pos, skipped: true)
                    }
                }
            }

            memo[key] = bestCost
            choice[key] = bestTrans
            return bestCost
        }

        guard solve(0, 0) < inf else { return nil }

        var owner = Array(repeating: -1, count: lCount)
        var pos = 0
        var lastOwner = -1

        for si in 0..<sCount {
            guard let trans = choice[si * stride + pos] else { return nil }
            switch steps[si] {
            case .wild(let wordIndices, let allowLetterSplit, _):
                let slice = Array(letters[pos..<trans.nextPos])
                guard let shares = shareMorae(slice, count: wordIndices.count, allowLetterSplit: allowLetterSplit) else {
                    return nil
                }
                var at = pos
                for (k, share) in shares.enumerated() {
                    for i in 0..<share.count {
                        owner[at + i] = wordIndices[k]
                    }
                    at += share.count
                }
                lastOwner = wordIndices[wordIndices.count - 1]

            case .anchor(let wordIndex, _, let precededBySokuon):
                for i in pos..<trans.matchStart {
                    let isGeminate = i == trans.matchStart - 1
                        && precededBySokuon
                        && trans.matchStart < lCount
                        && isSokuonDoubleConsonant(letters[i], letters[trans.matchStart])
                    owner[i] = isGeminate ? wordIndex : lastOwner
                }
                for i in trans.matchStart..<trans.nextPos {
                    owner[i] = wordIndex
                }
                lastOwner = wordIndex

            case .optional(let wordIndex, _, _):
                if !trans.skipped {
                    for i in trans.matchStart..<trans.nextPos {
                        owner[i] = wordIndex
                    }
                    lastOwner = wordIndex
                }
            }
            pos = trans.nextPos
        }

        for i in pos..<lCount {
            owner[i] = lastOwner
        }
        guard let firstValid = owner.first(where: { $0 >= 0 }) else { return nil }
        return owner.map { $0 >= 0 ? $0 : firstValid }
    }

    private static func letterWeight(_ text: String) -> Int {
        max(1, fold(text).count)
    }

    private static func splitTime(
        texts: [String],
        wordIndex: Int,
        start: Double,
        end: Double
    ) -> [LyricRomanWordPayload] {
        let total = texts.reduce(0) { $0 + letterWeight($1) }
        var at = start
        var used = 0
        return texts.map { text in
            used += letterWeight(text)
            let next = start + ((end - start) * Double(used) / Double(total)).rounded()
            let piece = LyricRomanWordPayload(text: text, start: at, end: next, word: wordIndex)
            at = next
            return piece
        }
    }

    private static func build(
        tokens: [Token],
        ownerOfLetter: [Int],
        words: [LyricWordPayload]
    ) -> [LyricRomanWordPayload] {
        var rawParts: [LyricRomanWordPayload] = []
        var letterCursor = 0

        for (tIdx, token) in tokens.enumerated() {
            if token.letters.isEmpty {
                if !rawParts.isEmpty {
                    let last = rawParts[rawParts.count - 1]
                    rawParts[rawParts.count - 1] = LyricRomanWordPayload(
                        text: "\(last.text) \(token.text)",
                        start: last.start,
                        end: last.end,
                        word: last.word
                    )
                }
                continue
            }

            var runs: [(word: Int, text: String)] = []
            var leadingNonLetters = ""

            func appendToRun(owner: Int, piece: String) {
                if let last = runs.last, last.word == owner {
                    runs[runs.count - 1].text += piece
                } else {
                    runs.append((owner, leadingNonLetters + piece))
                    leadingNonLetters = ""
                }
            }

            for tc in token.chars {
                if tc.folded.isEmpty {
                    if !runs.isEmpty {
                        runs[runs.count - 1].text.append(tc.raw)
                    } else {
                        leadingNonLetters.append(tc.raw)
                    }
                    continue
                }
                let charOwners = (0..<tc.folded.count).map { ownerOfLetter[letterCursor + $0] }
                letterCursor += tc.folded.count
                let firstOwner = charOwners[0]
                if charOwners.allSatisfy({ $0 == firstOwner }) {
                    // 同一字符展开的全部音素归属同一个词元时保留原字符（保留声调或长音符号如 gù / rū）
                    appendToRun(owner: firstOwner, piece: String(tc.raw))
                } else {
                    // 宏长音字符（如 ō -> ou）内部跨词元切分时，按展开后的单字母分别归入各自词元（如 思う + omō -> omo + u）
                    for (li, letter) in tc.folded.enumerated() {
                        appendToRun(owner: charOwners[li], piece: String(letter))
                    }
                }
            }

            if tIdx < tokens.count - 1, !runs.isEmpty {
                runs[runs.count - 1].text += " "
            }
            for run in runs {
                let w = words[run.word]
                rawParts.append(LyricRomanWordPayload(text: run.text, start: w.start, end: w.end, word: run.word))
            }
        }

        var output: [LyricRomanWordPayload] = []
        for (wIdx, word) in words.enumerated() {
            let parts = rawParts.filter { $0.word == wIdx }
            if parts.count > 1 {
                output.append(contentsOf: splitTime(texts: parts.map(\.text), wordIndex: wIdx, start: word.start, end: word.end))
            } else {
                output.append(contentsOf: parts)
            }
        }
        return output
    }

    private static func pairPerCharacter(
        tokens: [Token],
        words: [LyricWordPayload]
    ) -> [LyricRomanWordPayload]? {
        let joined = words.map(\.text).joined()
        if joined.contains(where: isKanaCharacter) || !hasHan(joined) {
            return nil
        }
        let contentIndices = words.enumerated().compactMap { idx, w -> Int? in
            (!fold(w.text).isEmpty || hasHan(w.text)) ? idx : nil
        }
        let lettered = tokens.filter { !$0.letters.isEmpty }
        if contentIndices.count == lettered.count {
            let validLengths = contentIndices.allSatisfy { idx in
                let cleaned = stripNonWordChars(words[idx].text)
                return cleaned.count == 1 || !hasHan(words[idx].text)
            }
            if validLengths {
                return contentIndices.enumerated().map { k, wIdx in
                    let w = words[wIdx]
                    let suffix = k < contentIndices.count - 1 ? " " : ""
                    return LyricRomanWordPayload(
                        text: lettered[k].text + suffix,
                        start: w.start,
                        end: w.end,
                        word: wIdx
                    )
                }
            }
        }
        // 纯汉字日文短句（2~4 个单汉字词元）：兼容单块连写（永遠 → eien）与严格日文单音拍空格切分（人 生 → ji n se i），拒绝中文拼音/粤拼错配
        let isAllSingleHan = contentIndices.count >= 2 && contentIndices.count <= 4
            && contentIndices.allSatisfy { idx in
                let cleaned = stripNonWordChars(words[idx].text)
                return cleaned.count == 1 && hasHan(cleaned)
            }
        let allLetters = lettered.flatMap(\.letters)
        let isJapaneseMoraTokens = lettered.count > contentIndices.count
            && lettered.count <= contentIndices.count * 4
            && allLetters.count <= contentIndices.count * maxLettersPerHan
            && lettered.allSatisfy { isJapaneseMoraBareToken($0.text) }
        let isSingleBlockOrMoraSplit = (lettered.count == 1 && allLetters.count <= contentIndices.count * maxLettersPerHan)
            || isJapaneseMoraTokens
        if isAllSingleHan && isSingleBlockOrMoraSplit {
            if let shares = shareMorae(allLetters, count: contentIndices.count) {
                var owners: [Int] = []
                for (k, share) in shares.enumerated() {
                    owners.append(contentsOf: Array(repeating: contentIndices[k], count: share.count))
                }
                return build(tokens: tokens, ownerOfLetter: owners, words: words)
            }
        }
        return nil
    }

    // MARK: - 确定性平/片假名 -> Wanakana 兼容罗马音表

    private static let kanaDigraphs: [String: String] = [
        "きゃ": "kya", "きぃ": "kyi", "きゅ": "kyu", "きぇ": "kye", "きょ": "kyo",
        "ぎゃ": "gya", "ぎぃ": "gyi", "ぎゅ": "gyu", "ぎぇ": "gye", "ぎょ": "gyo",
        "しゃ": "sha", "しぃ": "syi", "しゅ": "shu", "しぇ": "she", "しょ": "sho",
        "じゃ": "ja",  "じぃ": "jyi", "じゅ": "ju",  "じぇ": "je",  "じょ": "jo",
        "ちゃ": "cha", "ちぃ": "cyi", "ちゅ": "chu", "ちぇ": "che", "ちょ": "cho",
        "ぢゃ": "dya", "ぢぃ": "dyi", "ぢゅ": "dyu", "ぢぇ": "dye", "ぢょ": "dyo",
        "にゃ": "nya", "にぃ": "nyi", "にゅ": "nyu", "にぇ": "nye", "にょ": "nyo",
        "ひゃ": "hya", "ひぃ": "hyi", "ひゅ": "hyu", "ひぇ": "hye", "ひょ": "hyo",
        "びゃ": "bya", "びぃ": "byi", "びゅ": "byu", "びぇ": "bye", "びょ": "byo",
        "ぴゃ": "pya", "ぴぃ": "pyi", "ぴゅ": "pyu", "ぴぇ": "pye", "ぴょ": "pyo",
        "みゃ": "mya", "みぃ": "myi", "みゅ": "myu", "みぇ": "mye", "みょ": "myo",
        "りゃ": "rya", "りぃ": "ryi", "りゅ": "ryu", "りぇ": "rye", "りょ": "ryo",
        "ふぁ": "fa",  "ふぃ": "fi",  "ふぅ": "fu",  "ふぇ": "fe",  "ふぉ": "fo",
        "ふゃ": "fya", "ふゅ": "fyu", "ふょ": "fyo",
        "うぁ": "wha", "うぃ": "wi",  "うぇ": "we",  "うぉ": "wo",
        "ゔぁ": "va",  "ゔぃ": "vi",  "ゔぇ": "ve",  "ゔぉ": "vo",  "ゔゅ": "vyu",
        "てぃ": "ti",  "てゅ": "tyu", "でぃ": "di",  "でゅ": "dyu",
        "とぅ": "tu",  "どぅ": "du",
        "つぁ": "tsa", "つぃ": "tsi", "つぇ": "tse", "つぉ": "tso",
        "くぁ": "kwa", "くぃ": "kwi", "くぇ": "kwe", "くぉ": "kwo",
        "ぐぁ": "gwa", "ぐぃ": "gwi", "ぐぇ": "gwe", "ぐぉ": "gwo"
    ]

    private static let kanaMonographs: [Character: String] = [
        "あ": "a",  "い": "i",   "う": "u",   "え": "e",  "お": "o",
        "か": "ka", "き": "ki",  "く": "ku",  "け": "ke", "こ": "ko",
        "さ": "sa", "し": "shi", "す": "su",  "せ": "se", "そ": "so",
        "た": "ta", "ち": "chi", "つ": "tsu", "て": "te", "と": "to",
        "な": "na", "に": "ni",  "ぬ": "nu",  "ね": "ne", "の": "no",
        "は": "ha", "ひ": "hi",  "ふ": "fu",  "へ": "he", "ほ": "ho",
        "ま": "ma", "み": "mi",  "む": "mu",  "め": "me", "も": "mo",
        "や": "ya", "ゆ": "yu",  "よ": "yo",
        "ら": "ra", "り": "ri",  "る": "ru",  "れ": "re", "ろ": "ro",
        "わ": "wa", "ゐ": "wi",  "ゑ": "we",  "を": "wo", "ん": "n",
        "が": "ga", "ぎ": "gi",  "ぐ": "gu",  "げ": "ge", "ご": "go",
        "ざ": "za", "じ": "ji",  "ず": "zu",  "ぜ": "ze", "ぞ": "zo",
        "だ": "da", "ぢ": "di",  "づ": "du",  "で": "de", "ど": "do",
        "ば": "ba", "び": "bi",  "ぶ": "bu",  "べ": "be", "ぼ": "bo",
        "ぱ": "pa", "ぴ": "pi",  "ぷ": "pu",  "ぺ": "pe", "ぽ": "po",
        "ゔ": "vu",
        "ぁ": "a",  "ぃ": "i",   "ぅ": "u",   "ぇ": "e",  "ぉ": "o",
        "ゃ": "ya", "ゅ": "yu",  "ょ": "yo",  "ゎ": "wa", "ゕ": "ka", "ゖ": "ke"
    ]

    /// 将平假名/片假名（含半角片假名、浊音组合、拗音、促音 `っ`、长音 `ー`）确定性转为与 `wanakana.toRomaji` 一致的罗马音
    static func kanaToRomaji(_ input: String) -> String {
        // 先经 NFKC + NFC 将半角片假名（ｶﾞ -> ガ）与分解浊点（か+゙ -> が）归一，再把片假名平移到平假名码位
        let normalized = input.decomposedStringWithCompatibilityMapping.precomposedStringWithCanonicalMapping
        var hiraChars: [Character] = []
        hiraChars.reserveCapacity(normalized.count)
        for ch in normalized {
            if ch.unicodeScalars.count == 1, let u = ch.unicodeScalars.first {
                if (0x30A1...0x30F6).contains(u.value), let mapped = UnicodeScalar(u.value - 0x60) {
                    hiraChars.append(Character(mapped))
                    continue
                }
            }
            hiraChars.append(ch)
        }

        var out = ""
        var i = 0
        var pendingSokuon = false

        while i < hiraChars.count {
            let ch = hiraChars[i]
            if ch == "っ" {
                pendingSokuon = true
                i += 1
                continue
            }
            if ch == "ー" {
                if let last = out.last, vowels.contains(last) {
                    out.append(last)
                }
                pendingSokuon = false
                i += 1
                continue
            }

            var syllableRomaji: String? = nil
            var consumed = 1
            if i + 1 < hiraChars.count {
                let pair = String([ch, hiraChars[i + 1]])
                if let dig = kanaDigraphs[pair] {
                    syllableRomaji = dig
                    consumed = 2
                }
            }
            if syllableRomaji == nil {
                syllableRomaji = kanaMonographs[ch]
            }

            if let roma = syllableRomaji {
                if pendingSokuon, let first = roma.first, !vowels.contains(first), first != "n" {
                    out.append(first)
                }
                pendingSokuon = false
                out += roma
            } else {
                pendingSokuon = false
                out.append(ch)
            }
            i += consumed
        }
        return out
    }

    // MARK: - 逐行读音语种识别与同语言自动隐藏（1:1 对齐 web/src/lib/lyrics/lyric-pronunciation.ts）

    private static let cantoneseParticles: Set<Character> = Set("嘅咗喺冇係唔啲嚟咁乜咩仲畀揾搵睇佢哋")
    private static let hokkienSingleChars: Set<Character> = Set("袂毋𨑨迌佇囥")
    private static let hokkienPhrases: [String] = ["啥物", "歹势", "歹勢", "仝款", "按怎", "家己", "佗位", "叨位"]
    private static let simpDistinctChars: Set<Character> = Set("们这为说时来对会着过还让给从没进动发开见经现样点听风爱觉梦泪岁声词乐车长门问间里后无东难写读语话谁请问谢认识学写书画电脑机车飞关总结实际应当应该变变化处总体万与业丛严丧个丰临丽举义乔习乡买乱干亏云亚产亲亿仅仆仍仓仪优价储儿党兰兴养兽内册军农冠冲决况冻净准凉减几凤凭凯出击刘则刚创删别刮到制刷券刺刻剂")
    private static let tradDistinctChars: Set<Character> = Set("們這為說時來對會著過還讓給從沒進動發開見經現樣點聽風愛覺夢淚歲聲詞樂車長門問間裡後無東難寫讀語話誰請問謝認識學書畫電腦機車飛關總結實際應當應該變變化處總體萬與業叢嚴喪個豐臨麗舉義喬習鄉買亂乾虧雲亞產親億僅僕仍倉儀優價儲兒黨蘭興養獸內冊軍農冠沖決況凍淨準涼減幾鳳憑凱出擊劉則剛創刪別刮到制刷券刺刻劑")
    private static let englishFunctionWords: Set<String> = [
        "i", "you", "he", "she", "it", "we", "they", "me", "him", "her", "us", "them",
        "my", "your", "his", "its", "our", "their", "am", "is", "are", "was", "were",
        "be", "been", "do", "does", "did", "have", "has", "had", "can", "could", "will",
        "would", "shall", "should", "may", "might", "must", "a", "an", "the", "and", "or",
        "but", "if", "so", "no", "not", "yes", "in", "on", "at", "to", "for", "of", "from",
        "by", "with", "as", "up", "out", "off", "down", "all", "go", "come", "see", "say",
        "let", "get", "got", "put", "run", "love", "like", "know", "want", "need", "feel",
        "make", "take", "time", "day", "way", "now", "here", "one", "two", "why", "who",
        "how", "what", "when", "where", "this", "that", "im", "dont", "away", "never",
        "just", "into", "through", "under", "over", "after", "before", "again", "still",
        "back", "more", "only", "ever", "every", "there", "about", "around", "without"
    ]
    private static let jyutpingRegex = try? NSRegularExpression(pattern: #"\b[a-z]{1,6}[1-6]\b"#)

    private static func containsBopomofo(_ s: String) -> Bool {
        s.unicodeScalars.contains { (0x3100...0x312F).contains($0.value) || (0x31A0...0x31BF).contains($0.value) }
    }

    private static func containsJyutping(_ s: String) -> Bool {
        let lower = s.lowercased()
        guard let re = jyutpingRegex else { return false }
        return re.firstMatch(in: lower, range: NSRange(lower.startIndex..., in: lower)) != nil
    }

    private static func containsCantoneseParticle(_ s: String) -> Bool {
        s.contains { cantoneseParticles.contains($0) }
    }

    private static func containsHokkienMarker(_ s: String) -> Bool {
        if s.contains(where: { hokkienSingleChars.contains($0) }) { return true }
        return hokkienPhrases.contains { s.contains($0) }
    }

    static func normalizePronunciationLangTag(_ raw: String?) -> String? {
        guard let cleaned = raw?.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "_", with: "-")
            .lowercased(),
              !cleaned.isEmpty,
              !cleaned.contains("-latn") else {
            return nil
        }
        if cleaned == "other" { return "other" }
        if cleaned == "zh-hk" || cleaned == "zh-mo" || cleaned.hasPrefix("zh-hk-") || cleaned.hasPrefix("zh-mo-") || cleaned.hasSuffix("-hk") || cleaned.hasSuffix("-mo") {
            return "zh-hk"
        }
        if cleaned == "zh-tw" || cleaned.hasPrefix("zh-tw-") || cleaned.hasSuffix("-tw") || cleaned.contains("hant") {
            return "zh-tw"
        }
        if cleaned == "zh" || cleaned.hasPrefix("zh-") { return "zh" }
        if cleaned == "en" || cleaned.hasPrefix("en-") { return "en" }
        if cleaned == "ja" || cleaned.hasPrefix("ja-") || cleaned == "jp" { return "ja" }
        if cleaned == "ko" || cleaned.hasPrefix("ko-") || cleaned == "kr" { return "ko" }
        let head = cleaned.split(separator: "-").first ?? ""
        return (2...3).contains(head.count) ? "other" : nil
    }

    private static func detectLatinLang(_ words: [String]) -> String {
        guard !words.isEmpty else { return "other" }
        var hits = Set<String>()
        var hitTokens = 0
        var strongHits = 0
        for w in words where englishFunctionWords.contains(w) {
            hits.insert(w)
            hitTokens += 1
            if w.count >= 3 || w == "im" { strongHits += 1 }
        }
        if words.count <= 6 {
            if strongHits >= 1 && hitTokens * 4 >= words.count { return "en" }
            if hits.count >= 2 && hitTokens * 5 >= words.count * 3 { return "en" }
            return "other"
        }
        if hits.count >= 2 && strongHits >= 1 && hitTokens * 100 >= words.count * 12 {
            return "en"
        }
        return "other"
    }

    private static func detectTextsLang(_ texts: [String], explicitTag: String? = nil) -> String? {
        let normTag = normalizePronunciationLangTag(explicitTag)
        var han = 0, kana = 0, hang = 0, latin = 0, other = 0, trad = 0, simp = 0
        var latinWords: [String] = []
        var curWord = ""

        func flushWord() {
            if !curWord.isEmpty {
                latinWords.append(curWord)
                curWord.removeAll(keepingCapacity: true)
            }
        }

        for text in texts {
            for ch in text {
                if isKanaCharacter(ch) {
                    flushWord()
                    kana += 1
                } else if ch.unicodeScalars.contains(where: { (0xAC00...0xD7AF).contains($0.value) || (0x1100...0x11FF).contains($0.value) || (0x3130...0x318F).contains($0.value) }) {
                    flushWord()
                    hang += 1
                } else if ch.unicodeScalars.contains(where: isHanScalar) {
                    flushWord()
                    han += 1
                    if tradDistinctChars.contains(ch) { trad += 1 }
                    if simpDistinctChars.contains(ch) { simp += 1 }
                } else if ch.unicodeScalars.allSatisfy({ (0x41...0x5A).contains($0.value) || (0x61...0x7A).contains($0.value) || (0xC0...0x24F).contains($0.value) }) {
                    latin += 1
                    curWord += ch.lowercased()
                } else if ch == "'" || ch == "’" {
                    continue
                } else if ch.isLetter {
                    flushWord()
                    other += 1
                } else {
                    flushWord()
                }
            }
            flushWord()
        }

        let total = han + kana + hang + latin + other
        if total == 0 { return normTag }
        let cjk = han + kana + hang

        // 1:1 对齐 web/src/lib/lyrics/lyric-language.ts L312-347：先用实际字形交叉校验显式标签
        switch normTag {
        case "ja":
            if kana > 0 || (han > 0 && han <= 4 && hang == 0 && latin == 0 && other == 0 && simp == 0) {
                return "ja"
            }
        case "ko":
            if hang > 0 { return "ko" }
        case "en":
            if latin > 0 && (cjk == 0 || latin > cjk * 2) { return "en" }
        case "other":
            if (other > 0 || latin > 0) && cjk == 0 { return "other" }
        case "zh-tw", "zh-hk":
            if kana == 0 && hang == 0 && han > 0 {
                if simp >= 2 && simp > trad * 2 { return "zh" }
                return normTag
            }
        case "zh":
            if kana == 0 && hang == 0 {
                if han == 0 && latin > other { return detectLatinLang(latinWords) }
                if trad >= 2 && trad > simp * 2 { return "zh-tw" }
                if han > 0 { return "zh" }
            }
        default:
            break
        }

        if kana >= 1 && (texts.count == 1 || Double(kana) >= Double(max(cjk, 1)) * 0.05) {
            return "ja"
        }
        if hang >= 1 && (texts.count == 1 || Double(hang) >= Double(total) * 0.1) {
            return "ko"
        }
        if han > 0 && (latin == 0 || Double(han) >= Double(latin) * 0.15) {
            if trad >= 2 && trad > simp * 2 { return "zh-tw" }
            return "zh"
        }
        if latin >= other && latin > 0 {
            return detectLatinLang(latinWords)
        }
        if other > 0 { return "other" }
        return normTag
    }

    static func detectSongPronunciationLang(
        texts: [String],
        nativeRomanizations: [String] = [],
        aiSongLang: String?
    ) -> String? {
        if let aiLang = aiSongLang, !aiLang.isEmpty {
            return aiLang == "other" ? "other" : (normalizePronunciationLangTag(aiLang) ?? aiLang)
        }
        var detected = detectTextsLang(texts)
        if detected == "zh" || detected == "zh-tw" {
            if texts.contains(where: containsCantoneseParticle) {
                detected = "zh-hk"
            } else if texts.contains(where: containsHokkienMarker) {
                detected = "other"
            }
        }
        let nativeJyutpingCount = nativeRomanizations.reduce(0) { $0 + (containsJyutping($1) ? 1 : 0) }
        if nativeJyutpingCount >= 2 && (detected == "zh" || detected == "zh-tw" || detected == "zh-hk" || (detected == nil && texts.contains(where: hasHan))) {
            return "zh-hk"
        }
        return detected
    }

    static func detectLinePronunciationLang(text: String, pron: String?, songLang: String?) -> String {
        let rom = pron?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !rom.isEmpty && containsBopomofo(rom) { return "zh-tw" }
        if !rom.isEmpty && containsJyutping(rom) { return "zh-hk" }
        if containsCantoneseParticle(text) { return "zh-hk" }
        if containsHokkienMarker(text) { return "other" }
        if let detected = detectTextsLang([text], explicitTag: songLang) {
            return detected
        }
        if songLang == "other" { return "other" }
        return normalizePronunciationLangTag(songLang) ?? "other"
    }

    static func shouldHideSameLangPronunciation(lineLang: String?, targetLang: String) -> Bool {
        guard let lineLang, !lineLang.isEmpty, lineLang != "other" else { return false }
        let norm: String? = (lineLang == "zh-tw" || lineLang == "zh-hk")
            ? lineLang
            : normalizePronunciationLangTag(lineLang)
        guard let norm, norm != "other", norm != "ja", norm != "ko" else { return false }
        let normTarget = (targetLang == "zh-tw" || targetLang == "zh-hk")
            ? targetLang
            : (normalizePronunciationLangTag(targetLang) ?? targetLang)
        if normTarget == "zh" || normTarget == "zh-tw" {
            return norm == "zh" || norm == "zh-tw"
        }
        if normTarget == "zh-hk" {
            return norm == "zh-hk"
        }
        if normTarget == "en" {
            return norm == "en"
        }
        return false
    }
}
