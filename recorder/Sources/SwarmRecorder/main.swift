import AppKit
import AVFoundation
import Foundation
import RecorderKit   // WidgetPlacement для --selftest-widget

// Режим --selftest: headless-проверка захвата системного звука без меню-бара.
// Пишет ~6с, параллельно проигрывая клип через afplay, печатает размер файла.
func runSelfTest() {
    let tmp = FileManager.default.temporaryDirectory
    let sysURL = tmp.appendingPathComponent("swarm-selftest-sys.m4a")
    let micURL = tmp.appendingPathComponent("swarm-selftest-mic.m4a")
    let rec = AudioRecorder()
    Task {
        do {
            NSLog("selftest: запускаю захват…")
            try await rec.start(systemURL: sysURL, micURL: micURL)

            // Источник системного звука для захвата.
            let clip = FileManager.default.fileExists(atPath: "/tmp/e2e.m4a")
                ? "/tmp/e2e.m4a" : "/System/Library/Sounds/Glass.aiff"
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/afplay")
            p.arguments = [clip]
            try? p.run()

            try await Task.sleep(nanoseconds: 6_000_000_000)
            if p.isRunning { p.terminate() }

            let res = try await rec.stop()
            func sz(_ u: URL) -> Int { ((try? FileManager.default.attributesOfItem(atPath: u.path))?[.size] as? Int) ?? 0 }
            print("SELFTEST_CAPTURE system=\(sz(res.system)) mic=\(res.mic.map { String(sz($0)) } ?? "none")")
            NSLog("selftest: захват готов, system=\(sz(res.system)) mic=\(res.mic != nil)")

            // Полный цикл (если есть config.json): claim + загрузка своим же SwarmClient.
            if let cfg = try? SwarmConfig.load() {
                let client = SwarmClient(config: cfg)
                let now = ISO8601DateFormatter().string(from: Date())
                let req = ClaimRequest(
                    identityKind: .manual,
                    identityKey: "manual:selftest-\(UUID().uuidString)",
                    title: "Selftest захват",
                    startedAt: now, endedAt: now, agentVersion: "0.1.0-selftest"
                )
                let claim = try await client.claim(req)
                print("SELFTEST_CLAIM meeting_id=\(claim.meetingId) decision=\(claim.decision)")
                if claim.shouldTranscribe {
                    let sysParts = try await Segmenter.segment(res.system)
                    var micParts: [AudioPart] = []
                    if let micURL = res.mic { micParts = try await Segmenter.segment(micURL, allowEmpty: true) }
                    let ing = try await client.uploadAudio(meetingID: claim.meetingId, system: sysParts, mic: micParts)
                    print("SELFTEST_UPLOAD meeting_id=\(claim.meetingId) status=\(ing.summaryStatus ?? "?")")
                }
            } else {
                print("SELFTEST_NOCONFIG (только захват, без отправки)")
            }
            exit(0)
        } catch {
            print("SELFTEST_ERROR \(error)")
            NSLog("selftest: ОШИБКА \(error)")
            exit(1)
        }
    }
    RunLoop.main.run()
}

// Режим --selftest-quarantine: смоук спасательного пути для ОТКЛОНЁННОЙ записи (decision=defer).
// До 17.08.2026 такая запись просто удалялась с диска (инцидент: испарилось 2ч26м), поэтому путь
// «отказ → карантин → дослать вручную» обязан быть проверяемым, а не «по коду должно работать».
// Гоняет НАСТОЯЩИЙ UploadQueue на синтетических файлах и убирает за собой.
func runQuarantineSelfTest() {
    Task {
        let fm = FileManager.default
        let meetingId = "selftest-\(UUID().uuidString)"
        let support = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("SwarmRecorder", isDirectory: true)
        // Имитируем durable-папку записи: два системных сегмента + микрофон.
        let recDir = support.appendingPathComponent("recording", isDirectory: true)
            .appendingPathComponent(meetingId, isDirectory: true)
        try? fm.createDirectory(at: recDir, withIntermediateDirectories: true)
        let payload = Data(repeating: 0x41, count: 4096)
        let segs: [(url: URL, offset: Double)] = [
            (recDir.appendingPathComponent("sys0.m4a"), 0),
            (recDir.appendingPathComponent("sys1.m4a"), 300)
        ]
        for s in segs { try? payload.write(to: s.url) }
        let mic = recDir.appendingPathComponent("mic.m4a")
        try? payload.write(to: mic)

        let iso = ISO8601DateFormatter().string(from: Date())
        var failures = 0
        func check(_ cond: Bool, _ what: String) {
            print("\(cond ? "  ok  " : "  FAIL") \(what)")
            if !cond { failures += 1 }
        }

        do {
            try await UploadQueue.shared.quarantineDeferred(
                meetingId: meetingId, systemSegments: segs, micURL: mic,
                micStartOffset: 0.01, startISO: iso, endISO: iso,
                // Ключ встречи для перезаявки. SWARM_SELFTEST_KEY (календарный ключ, заранее
                // занятый короткой записью) даёт проверить именно ПЕРЕХВАТ; без него — manual,
                // который дедупа не знает и перехват не проверяет.
                claimRetry: PendingUpload.ClaimRetry(
                    identityKind: ProcessInfo.processInfo.environment["SWARM_SELFTEST_KEY"] != nil ? "calendar" : "manual",
                    identityKey: ProcessInfo.processInfo.environment["SWARM_SELFTEST_KEY"] ?? "manual:\(meetingId)",
                    title: "Selftest карантин", startedAt: iso, endedAt: iso, recordedSeconds: 8785))
        } catch {
            print("  FAIL карантин бросил: \(error)"); exit(1)
        }
        let failedDir = support.appendingPathComponent("failed", isDirectory: true)
            .appendingPathComponent(meetingId, isDirectory: true)
        check(fm.fileExists(atPath: failedDir.appendingPathComponent("sys0.m4a").path)
              && fm.fileExists(atPath: failedDir.appendingPathComponent("sys1.m4a").path)
              && fm.fileExists(atPath: failedDir.appendingPathComponent("mic.m4a").path),
              "аудио переехало в failed/<id>/ (а не удалено)")
        check(fm.fileExists(atPath: failedDir.appendingPathComponent("meta.json").path),
              "сайдкар meta.json на месте (иначе sweepExpired и дослать не смогут)")
        check(!fm.fileExists(atPath: segs[0].url.path), "исходники из durable-папки убраны (не дубль)")
        let listed = await UploadQueue.shared.deferredIds()
        check(listed.contains(meetingId), "запись видна в deferredIds() → пункт меню «Дослать мою запись»")

        // Дослать при мёртвой сети: перезаявка не проходит → аудио ОБЯЗАНО остаться в карантине.
        // Раньше файлы переезжали в pending/ до получения права — а ingest без claim отбивает 403,
        // и запись зависала в очереди навсегда.
        let deadCfg = SwarmConfig(token: "selftest", ingestBaseURL: "http://127.0.0.1:1", webBaseURL: "")
        let pendingDir = support.appendingPathComponent("pending", isDirectory: true)
            .appendingPathComponent(meetingId, isDirectory: true)
        switch await UploadQueue.shared.resendDeferred(meetingId, config: deadCfg) {
        case .failed: check(true, "сеть недоступна → честный .failed (не молчаливый успех)")
        case .sent: check(false, "заявила об отправке при мёртвой сети")
        case .stillDeferred: check(false, "перепутала отказ сервера с отказом сети")
        }
        check(fm.fileExists(atPath: failedDir.appendingPathComponent("sys0.m4a").path),
              "аудио осталось в карантине (не переехало в pending/ без полученного права)")
        check(await UploadQueue.shared.deferredIds().contains(meetingId),
              "флаг deferred на месте → пункт меню не исчез, можно повторить позже")

        // Полный путь «отказ → перехват → отправка» проверяется против ЖИВОГО сервера, когда он
        // задан: SWARM_SELFTEST_URL + SWARM_SELFTEST_TOKEN (локальный контур из test-claim.sh).
        let env = ProcessInfo.processInfo.environment
        if let liveURL = env["SWARM_SELFTEST_URL"], let liveToken = env["SWARM_SELFTEST_TOKEN"] {
            let liveCfg = SwarmConfig(token: liveToken, ingestBaseURL: liveURL, webBaseURL: "")
            let outcome = await UploadQueue.shared.resendDeferred(meetingId, config: liveCfg)
            switch outcome {
            case .sent, .failed:
                // .failed допустим: локально выключен storage, ingest падает на записи файлов.
                // Важно другое — что перезаявка ПРОШЛА и папка уехала из карантина.
                check(!(await UploadQueue.shared.deferredIds().contains(meetingId)),
                      "живой сервер: право получено, запись вышла из карантина")
            case .stillDeferred(let holder):
                check(false, "живой сервер отказал (держит \(holder ?? "?")) — перехват не сработал")
            }
        } else {
            print("  skip живой прогон перезаявки (нет SWARM_SELFTEST_URL/SWARM_SELFTEST_TOKEN)")
        }

        // Уборка за собой.
        try? fm.removeItem(at: pendingDir)
        try? fm.removeItem(at: failedDir)
        try? fm.removeItem(at: recDir)
        print(failures == 0 ? "SELFTEST_QUARANTINE OK" : "SELFTEST_QUARANTINE FAILED (\(failures))")
        exit(failures == 0 ? 0 : 1)
    }
    RunLoop.main.run()
}

// Режим --selftest-notes: показать панель заметок с ПОДСТАВНЫМ контекстом «С прошлого раза»
// (issue #226). Нужен, чтобы проверить вёрстку блока в узких 312 pt до того, как функция
// meeting-context раскатана: без него единственный способ увидеть блок — живая запись после
// раскатки, то есть проверка после факта.
//   --selftest-notes            свёрнутое превью
//   --selftest-notes --keep N   держать N секунд
func runNotesSelfTest(seconds: Double) {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)

    let cfg = SwarmConfig(token: "selftest", ingestBaseURL: "http://127.0.0.1:1", webBaseURL: WebBase.current)
    Task { @MainActor in
        // Панель — main-actor: и берём, и трогаем её ТОЛЬКО отсюда, иначе Swift 6 это запретит.
        let panel = LiveNotesPanel.shared
        await panel.show(config: cfg, initialTitle: "Dodo Pizza Bulgaria",
                         micLevel: { 0.2 }, systemLevel: { 0.1 },
                         onStop: { exit(0) }, onCollapse: {})
        // Данные — как их отдаёт meeting-context для реального созвона с Болгарией
        // (проверено на проде: тезисы встречи 02.09; задачи стороны BG — «Посмотреть
        // рейтинги Болгарии» и «Трекер задач Болгарии», к той встрече они не привязаны).
        panel.setContext(MeetingContext(
            country: "BG",
            meeting: .init(entry_id: "048f3a55-7f3f-431d-ad0e-7a88b51f60b4",
                           title: "Dodo Pizza Bulgaria",
                           date: "2026-09-02",
                           sections: ["Болгария", "Персонал", "Решения и договорённости"],
                           bullets: ["Бургас: не хватает курьеров, спрос выше мощностей",
                                     "Тематическая коробка: продажи планируются 35 дней",
                                     "Контакт-центр: предложено объединить страны региона"],
                           total_bullets: 12,
                           full_text: "### Болгария\n- Бургас: не хватает курьеров, спрос выше мощностей\n- Тематическая коробка: продажи планируются 35 дней\n### Персонал\n- Николь второй месяц в команде\n### Решения и договорённости\n- считаем P&L по новой схеме",
                           truncated: false),
            tasks: [
                .init(id: "t1", title: "Посмотреть рейтинги Болгарии", due_date: "2026-09-04", assignees: [], status: "open"),
                .init(id: "t2", title: "Трекер задач Болгарии", due_date: nil, assignees: [], status: "in_progress"),
            ],
            reason: nil))
        print("selftest-notes: панель показана с подставным контекстом (BG)")
        // Печатаем СОДЕРЖИМОЕ блока, а не только факт показа: свёрнутый вид, затем раскрытый.
        @MainActor func dump(_ tag: String) {
            print("  [\(tag)] высота окна \(Int(panel.panelHeightForTests)) pt, строк \(panel.contextRowsForTests.count):")
            for r in panel.contextRowsForTests { print("    · \(r.replacingOccurrences(of: "\n", with: " ⏎ ").prefix(88))") }
        }
        print("  пометок человека в буфере ДО контекста: \(panel.noteBufferCountForTests)")
        dump("свёрнуто")
        panel.expandForTests(tezisy: true, tasks: true)
        dump("раскрыто")
        panel.expandForTests(tezisy: false, tasks: false)
        // Барьер: показ контекста не должен добавить ни одной пометки человека —
        // иначе тезисы прошлой встречи уехали бы к текущей записи.
        print("  пометок человека в буфере ПОСЛЕ контекста: \(panel.noteBufferCountForTests) (должно быть 0)")
    }

    DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { exit(0) }
    app.run()
}

// Режим --selftest-widget: показать окно (баннер встречи или капсулу записи) в ДЕФОЛТНОЙ
// позиции и напечатать её геометрию. Заведён 03.09.2026 вместе с подъёмом дефолта на два
// фрейма: иначе положение окна проверяется только реальной записью — то есть мусорной
// встречей в проде, — а «на глаз выше/ниже» проверкой не является.
//   --selftest-widget            баннер встречи, 20 секунд
//   --selftest-widget --pill     капсула записи
//   --selftest-widget --morph    переключать баннер ↔ капсулу каждые 2.5 с (видно анимацию
//                                перехода и то, что окно ОДНО, а не два разных)
//   --selftest-widget --keep N   держать N секунд
// Сохранённую позицию режим НЕ трогает и НЕ читает: проверяем именно дефолт.
func runWidgetSelfTest(pill: Bool, morph: Bool = false, seconds: Double) {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)

    // Дефолт считается от чистого состояния: если окно раньше перетаскивали, сохранённая
    // позиция победила бы и мы проверили бы не то, что видит новый человек.
    let savedKey = "widget.inset"
    let saved = UserDefaults.standard.string(forKey: savedKey)
    UserDefaults.standard.removeObject(forKey: savedKey)

    let widget = RecorderWidget()
    if pill {
        widget.showRecording(startedAt: Date())
    } else {
        let now = Date()
        let notice = MeetingNotice.compose(title: "Проверка положения окна",
                                           start: now.addingTimeInterval(600),
                                           end: now.addingTimeInterval(4200),
                                           now: now)
        widget.showPending(notice: notice, canJoin: true)
    }

    // Печать — после прохода RunLoop: до него окно ещё не разложено по констрейнтам.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) {
        let vf = NSScreen.main?.visibleFrame ?? .zero
        guard let f = widget.currentFrame else { NSLog("selftest-widget: окна нет"); exit(1) }
        let topGap = vf.maxY - f.maxY          // сколько от верха рабочей области до верха окна
        let expectedNoLift = vf.maxY - vf.height * WidgetPlacement.topFraction - f.height
        print("selftest-widget: режим=\(pill ? "капсула" : "баннер")")
        print("  visibleFrame = \(vf)")
        print("  окно         = \(f)")
        print("  отступ сверху = \(Int(topGap)) пт   (headerBand = \(Int(WidgetPlacement.headerBand)))")
        print("  подъём        = \(Int(f.origin.y - expectedNoLift)) пт   (defaultLift = \(Int(WidgetPlacement.defaultLift)))")
    }

    // Переключение режимов по таймеру: так видно и анимацию перехода, и то, что окно одно.
    if morph {
        var showingPill = pill
        let t = Timer.scheduledTimer(withTimeInterval: 2.5, repeats: true) { _ in
            showingPill.toggle()
            if showingPill {
                widget.showRecording(startedAt: Date())
            } else {
                let now = Date()
                widget.showPending(notice: MeetingNotice.compose(title: "Проверка положения окна",
                                                                 start: now.addingTimeInterval(600),
                                                                 end: now.addingTimeInterval(4200),
                                                                 now: now),
                                   canJoin: true)
            }
            // Рамку читаем ПОСЛЕ анимации перехода: сразу после переключения она ещё
            // старая, и лог печатал режим с рамкой предыдущего — врущая диагностика.
            let mode = showingPill ? "капсула" : "баннер"
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                if let f = widget.currentFrame {
                    print("  morph → \(mode): окно = \(f), правый край = \(Int(f.maxX)), верх = \(Int(f.maxY))")
                }
            }
        }
        RunLoop.main.add(t, forMode: .common)
    }

    // Раз в секунду печатаем состояние дыхания и прозрачность содержимого: обе вещи
    // по скриншоту не проверяются, а именно в них и живут регрессы.
    let watch = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { _ in
        print("  t+: пульсация=\(widget.isIdlePulsing ? "идёт" : "нет") contentAlpha=\(String(format: "%.2f", widget.contentAlpha))")
    }
    RunLoop.main.add(watch, forMode: .common)

    DispatchQueue.main.asyncAfter(deadline: .now() + seconds) {
        if let saved { UserDefaults.standard.set(saved, forKey: savedKey) }  // вернули как было
        exit(0)
    }
    app.run()
}

// Режим --analyze <file.m4a…>: печатает речевые блоки SilenceTrimmer и % экономии Whisper-минут.
// Временный debug для калибровки на реальных записях (сверка со ссылочным ffmpeg-замером).
func runAnalyze(_ files: [String]) {
    Task {
        for path in files {
            let url = URL(fileURLWithPath: path)
            let asset = AVURLAsset(url: url)
            let full = (try? await asset.load(.duration).seconds) ?? 0
            guard let analysis = await SilenceTrimmer.analyze(url) else {
                print("ANALYZE \(url.lastPathComponent): анализ не удался"); continue
            }
            let blocks = analysis.blocks
            print("ANALYZE \(url.lastPathComponent): \(analysis.logLine)")
            let speech = blocks.reduce(0.0) { $0 + ($1.end - $1.start) }
            let pct = full > 0 ? (1 - speech / full) * 100 : 0
            print(String(format: "ANALYZE %@: полн %.0fс, речь %.0fс, блоков %d → экономия -%.0f%%",
                         url.lastPathComponent, full, speech, blocks.count, pct))
        }
        exit(0)
    }
    RunLoop.main.run()
}

// Режим --selftest-update: смоук пункта меню «Обновить bumblebee». Печатает решение, которое
// приняла бы кнопка (та же Updater.decide), и с флагом --apply реально запускает обновление.
// Без него кнопку нельзя проверить иначе как кликом на живой машине.
func runUpdateSelfTest(apply: Bool) {
    Task {
        let cfg = try? SwarmConfig.load()
        let decision = await Updater.decide(config: cfg, isIdle: true)
        switch decision {
        case .noConfig:            print("SELFTEST_UPDATE decision=no_config")
        case .notInstalled(let p): print("SELFTEST_UPDATE decision=not_installed path=\(p)")
        case .busy:                print("SELFTEST_UPDATE decision=busy")
        case .unreachable:         print("SELFTEST_UPDATE decision=unreachable")
        case .upToDate(let b):     print("SELFTEST_UPDATE decision=up_to_date build=\(b)")
        case .available(let b, let from, let url, let sha):
            print("SELFTEST_UPDATE decision=available from=\(from) to=\(b) url=\(url.lastPathComponent)")
            if apply {
                Updater.runUpdater(currentBuild: from, targetBuild: b, assetURL: url, sha256: sha)
                print("SELFTEST_UPDATE applied=yes (хелпер запущен, приложение перезапустится)")
            }
        }
        exit(0)
    }
    RunLoop.main.run()
}

// Every selftest reports missing artwork before capture, network or UI work (#225).
// This diagnostic-only mode lets the bundle check run without starting a recording.
if let mode = CommandLine.arguments.first(where: { $0.hasPrefix("--selftest") }) {
    setvbuf(stdout, nil, _IOLBF, 0)
    let hasMark = RoyArt.hasBundledMark
    if !hasMark {
        print("⚠️  BeeMark.png НЕ найден или не читается: значок будет ЗАПАСНОЙ, форма НЕ как в продукте.")
        print("    Проверять вид значка только из установленного бандла:")
        print("    /Applications/bumblebee.app/Contents/MacOS/SwarmRecorder \(mode) …")
    }
    if mode == "--selftest-resources" {
        print("SELFTEST_RESOURCES mark=\(hasMark ? "available" : "fallback")")
        exit(0)
    }
}

if CommandLine.arguments.contains("--meet-native-host") {
    MeetNativeHost.run()
} else if CommandLine.arguments.contains("--selftest-admission-bridge") {
    runMeetAdmissionBridgeSelfTest(listen: CommandLine.arguments.contains("--listen"))
} else if CommandLine.arguments.contains("--selftest-call-detector") {
    runCallDetectorSelfTest()
} else if CommandLine.arguments.contains("--selftest-meet-link") {
    runMeetingJoinSelfTest()
} else if CommandLine.arguments.contains("--selftest-backup-offer") {
    runBackupOfferSelfTest()
} else if CommandLine.arguments.contains("--selftest-call-prompt") {
    runRecordingPromptSelfTest()
} else if CommandLine.arguments.contains("--selftest-recording-start-thread") {
    runRecordingStartChecks()

} else if CommandLine.arguments.contains("--selftest-recording-board") {
    MainActor.assumeIsolated { runRecordingBoardChecks() }
} else if CommandLine.arguments.contains("--selftest-board-layout") {
    runBoardLayoutChecks()
} else if CommandLine.arguments.contains("--selftest-pill-drag") {
    runPillDragChecks()
} else if CommandLine.arguments.contains("--selftest-widget-corner") {
    MainActor.assumeIsolated { runRecorderCornerChecks() }
} else if CommandLine.arguments.contains("--selftest-widget-controls") {
    MainActor.assumeIsolated { runWidgetControlChecks(); runWidgetGuideChecks() }
} else if CommandLine.arguments.contains("--selftest-unified-pill") {
    runUnifiedPillChecks(keep: CommandLine.arguments.contains("--keep"))
} else if CommandLine.arguments.contains("--selftest-token-recovery-check") {
    runRecorderTokenRecoveryChecks()
} else if CommandLine.arguments.contains("--selftest-inline-notices-check") {
    runInlineNoticesChecks()
} else if CommandLine.arguments.contains("--selftest-inline-notices") {
    let keep = CommandLine.arguments.firstIndex(of: "--keep").flatMap { i -> Double? in
        i + 1 < CommandLine.arguments.count ? Double(CommandLine.arguments[i + 1]) : nil
    }
    runInlineNoticesSelfTest(seconds: keep ?? 120)
} else if CommandLine.arguments.contains("--selftest-notes") {
    let keep = CommandLine.arguments.firstIndex(of: "--keep").flatMap { i -> Double? in
        i + 1 < CommandLine.arguments.count ? Double(CommandLine.arguments[i + 1]) : nil
    }
    runNotesSelfTest(seconds: keep ?? 30)
} else if CommandLine.arguments.contains("--selftest-widget") {
    let keep = CommandLine.arguments.firstIndex(of: "--keep").flatMap { i -> Double? in
        i + 1 < CommandLine.arguments.count ? Double(CommandLine.arguments[i + 1]) : nil
    }
    runWidgetSelfTest(pill: CommandLine.arguments.contains("--pill"),
                      morph: CommandLine.arguments.contains("--morph"),
                      seconds: keep ?? 20)
} else if let ai = CommandLine.arguments.firstIndex(of: "--analyze") {
    runAnalyze(Array(CommandLine.arguments[(ai + 1)...]))
} else if CommandLine.arguments.contains("--selftest-audio-health") {
    // Actual AppKit warning rendering, without showing a window or reading audio/config.
    NSApplication.shared.setActivationPolicy(.prohibited)
    let widget = RecorderWidget()
    widget.setAudioSystemUnavailable(true)
    let expected = BoardL10n.text("audio.systemUnresponsive", lang: BoardL10n.language())
    guard widget.audioSystemWarningText == expected else { print("SELFTEST_AUDIO_HEALTH failed=warning"); exit(1) }
    print("SELFTEST_AUDIO_HEALTH warning=\(expected)")
    widget.setAudioSystemUnavailable(false)
    guard widget.audioSystemWarningText == nil else { print("SELFTEST_AUDIO_HEALTH failed=recovery"); exit(1) }
    print("SELFTEST_AUDIO_HEALTH recovery=clear")
    exit(0)
} else if CommandLine.arguments.contains("--selftest-update") {
    runUpdateSelfTest(apply: CommandLine.arguments.contains("--apply"))   // не возвращается до exit()
} else if CommandLine.arguments.contains("--selftest-pick") {
    setvbuf(stdout, nil, _IOLBF, 0)   // построчно: прогон читают из файла, пока он идёт
    let keep = CommandLine.arguments.firstIndex(of: "--keep").flatMap { i -> Double? in
        i + 1 < CommandLine.arguments.count ? Double(CommandLine.arguments[i + 1]) : nil
    }
    runPickSelfTest(seconds: keep ?? 180, openLinks: CommandLine.arguments.contains("--open"))
} else if CommandLine.arguments.contains("--selftest-missed") {
    setvbuf(stdout, nil, _IOLBF, 0)   // построчно: прогон читают из файла, пока он идёт
    let keep = CommandLine.arguments.firstIndex(of: "--keep").flatMap { i -> Double? in
        i + 1 < CommandLine.arguments.count ? Double(CommandLine.arguments[i + 1]) : nil
    }
    runMissedSelfTest(seconds: keep ?? 180, inviteFirst: CommandLine.arguments.contains("--invite-first"),
                      withMeeting: CommandLine.arguments.contains("--with-meeting"))
} else if CommandLine.arguments.contains("--selftest-reminder") {
    let keep = CommandLine.arguments.firstIndex(of: "--keep").flatMap { i -> Double? in
        i + 1 < CommandLine.arguments.count ? Double(CommandLine.arguments[i + 1]) : nil
    }
    runReminderSelfTest(seconds: keep ?? 40)
} else if CommandLine.arguments.contains("--selftest-status-poll") {
    runStatusPollingSelfTest()
} else if CommandLine.arguments.contains("--selftest-quarantine") {
    runQuarantineSelfTest()   // не возвращается (RunLoop) до exit()
} else if CommandLine.arguments.contains("--selftest") {
    runSelfTest()   // не возвращается (RunLoop) до exit()
} else {
    // Обычное приложение со значком в Dock и в ⌘Tab (решение владельца 23.10.2026): клик по
    // значку открывает доску «Сегодня». Меню в строке меню остаётся.
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.setActivationPolicy(.regular)
    app.run()
}
