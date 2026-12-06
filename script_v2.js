// 「音の位置を確かめる」モードで音声認識を再開するためのトークン
let positionListenToken = 0;

function stopAllSounds(announce = true) {
    playToken++; // 止められた再生のコールバックを無効にする
    positionListenToken++; // 待ち中の音声認識起動も無効にする
    if (currentAudio) {
        currentAudio.pause();
        currentAudio.currentTime = 0;
        currentAudio = null;
    }
    if (activeRecognition) {
        const r = activeRecognition;
        activeRecognition = null; // 先に外しておく（onendで「意図的に止めた」と判別するため）
        try { r.abort(); } catch (e) { /* ignore */ }
    }
    if (!announce) return;
    const status = document.getElementById("statusArea");
    if (!status) return;
    if (gameMode === "") {
        status.innerText = "音を止めたのだ。モードを選んでね。";
    } else if (gameMode === "position") {
        status.innerText = "音を止めたのだ。番号を押すか、番号を言ってね。";
    } else {
        status.innerText = "音を止めたのだ。「もどる」か「終了してスコアを保存」を選んでね。";
    }
}
```

#### ② `startPositionCheck()` と `previewPosition(value)` の更新
画面に入ったときに音声聞き取りを始め、番号再生（`quiz_X.mp3` → `answer_X.mp3`）が終わったあとに、再び次の番号を聞き取れるように再開します[cite: 2]。

```javascript
// 「音の位置を確かめる」モード：本番と同じ音(quiz_X)を聞いたあと、答え(answer_X)を読み上げる
function startPositionCheck() {
    stopAllSounds(false);
    gameMode = "position";
    answerLocked = true; // クイズ回答は受け付けない
    document.getElementById("modeSelection").classList.add("hidden");
    document.getElementById("positionArea").classList.remove("hidden");
    setBackButtonVisible(true);
    setStatusLive(false);
    const status = document.getElementById("statusArea");
    if (status) status.innerText = "確かめたい番号を押すか、言ってね。";
    startPositionListening();
}

function previewPosition(value) {
    if (gameMode !== "position") return;
    const id = fileIdFor(value);
    const status = document.getElementById("statusArea");
    if (status) status.innerText = `${value}番の音を再生中...（画面タップで停止）`;
    playSound(`sound/quiz_${id}.mp3`, () => {
        if (gameMode !== "position") return;
        playSound(`sound/answer_${id}.mp3`, () => {
            if (gameMode !== "position") return;
            if (status) status.innerText = "確かめたい番号を押すか、言ってね。";
            startPositionListening();
        });
    });
}
```[cite: 2]

#### ③ 「音の位置を確かめる」専用の音声認識関数を追加
`startAnswerListening()` のすぐ下あたりに、次の関数を追加します[cite: 2]。

```javascript
async function startPositionListening(retryCount = 0) {
    if (gameMode !== "position") return;

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const status = document.getElementById("statusArea");
    const hint = document.getElementById("positionHint");
    if (!SpeechRecognition) {
        if (hint) hint.innerText = "このブラウザは音声認識に対応していません。番号ボタンを押してください。";
        return;
    }

    // すでに動いている音声認識があれば止めてから始める
    if (activeRecognition) {
        const prev = activeRecognition;
        activeRecognition = null;
        try { prev.abort(); } catch (e) { /* ignore */ }
    }

    const listenId = ++positionListenToken;
    const startPlayToken = playToken;
    const isStale = () =>
        listenId !== positionListenToken ||
        startPlayToken !== playToken ||
        gameMode !== "position" ||
        currentAudio !== null;

    if (hint) hint.innerText = "番号を言うか、ボタンを押してください（「もどる」で戻れます）。";

    // まだマイク許可が済んでいない場合のみ確認
    if (localStorage.getItem("micAllowed") !== "1") {
        const permissionGranted = await requestMicrophoneAccess();
        if (!permissionGranted || isStale()) return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = "ja-JP";
    recognition.interimResults = false;
    recognition.maxAlternatives = 5;

    let gotResult = false;

    const isEchoWindow = () => {
        return currentAudio !== null || (Date.now() - lastAudioEndedAt) < ECHO_GUARD_MS;
    };

    const retryOrWait = () => {
        if (isStale() || retryCount >= 3) return;
        setTimeout(() => {
            if (!isStale()) startPositionListening(retryCount + 1);
        }, 700);
    };

    recognition.onresult = (event) => {
        if (isStale()) return;
        gotResult = true;
        if (isEchoWindow()) {
            setTimeout(() => {
                if (!isStale()) startPositionListening(retryCount);
            }, 300);
            return;
        }
        const results = event.results[0];
        for (let i = 0; i < results.length; i++) {
            const alt = results[i].transcript || "";
            const altNorm = alt.replace(/\s+/g, "");
            if (/もどる|戻る/.test(altNorm)) {
                goHome();
                return;
            }
            const num = parseSpokenNumber(alt);
            if (num !== null && ballPositions.includes(num)) {
                if (status) status.innerText = `${num}番を聞き取りました。再生します...`;
                previewPosition(num);
                return;
            }
        }
        if (status) status.innerText = "番号が聞き取れませんでした。もう一度番号を言うか、ボタンを押してね。";
        retryOrWait();
    };

    recognition.onerror = (e) => {
        if (e.error === "aborted") return;
        gotResult = true;
        if (isStale()) return;
        const blocked = e.error === "not-allowed" || e.error === "service-not-allowed" || e.error === "denied";
        if (blocked) {
            alertUser("マイクの許可が必要です。ブラウザの設定で許可するか、番号ボタンで確かめてね。");
            return;
        }
        retryOrWait();
    };

    recognition.onend = () => {
        const wasActive = activeRecognition === recognition;
        if (wasActive) activeRecognition = null;
        if (wasActive && !gotResult && !isStale()) {
            gotResult = true;
            retryOrWait();
        }
    };

    setTimeout(() => {
        if (isStale()) return;
        try {
            recognition.start();
            activeRecognition = recognition;
        } catch (e) {
            console.warn("position recognition start error", e);
        }
    }, ECHO_GUARD_MS);
}