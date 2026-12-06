// ==========================================
// 1. 初期設定・変数
// ==========================================
window.addEventListener('error', (ev) => {
    try {
        const status = document.getElementById('statusArea');
        if (status) status.innerText = 'エラー発生: ' + (ev.message || ev.error || 'unknown');
    } catch (e) { /* ignore */ }
    console.error('Unhandled error', ev);
});
window.addEventListener('unhandledrejection', (ev) => {
    try {
        const status = document.getElementById('statusArea');
        if (status) status.innerText = 'エラー(Promise): ' + (ev.reason && ev.reason.message ? ev.reason.message : String(ev.reason));
    } catch (e) { /* ignore */ }
    console.error('Unhandled rejection', ev);
});

let score = 0;
let practiceCount = 0;
let practiceCorrect = 0;
let currentCorrectAnswer = null;
let gameMode = "";
let currentAudio = null;      // 現在再生中の音声を保持
let activeRecognition = null; // 音声認識を停止するための参照
let rankingsUnsub = null;     // リアルタイム購読の解除関数
let lastAudioEndedAt = 0;     // 直前の音声再生が終わった時刻（エコー誤認識対策）
const ECHO_GUARD_MS = 500;
const NAME_MAX_LENGTH = 20;

let playToken = 0;            // 音声再生の世代番号。止められた古い再生のコールバックを無効にする
let positionListenToken = 0;  // 「音の位置の確認」モードで音声認識を再開するための世代番号
let howtoListenToken = 0;     // 「遊び方」画面で「もどる」を聞き取るための世代番号
let titleListenToken = 0;     // タイトル画面でモード等を聞き取るための世代番号
let answerLocked = true;      // 回答受付中でないとき true
let scoreSubmitted = false;   // スコアの二重送信を防ぐ
let greetingStarted = false;  // 挨拶＋「ゴールボール」確認を開始したか
let greetingAudioPlayed = false; // 挨拶音声が再生開始できたか

// iOS Safariで新しい Audio オブジェクトを作り続けないよう1つを使い回す
let sfxAudioEl = null;
function getSfxAudioEl() {
    if (!sfxAudioEl) {
        sfxAudioEl = new Audio();
    }
    return sfxAudioEl;
}

// 出題されるボールの位置
const ballPositions = [0, 1, 2, 3, 4, 4.5, 5, 6, 7, 8, 9];

// 「どこ？」のファイルリスト（soundフォルダ）
const whereSounds = [
    "sound/where_1.mp3",
    "sound/where_2.mp3",
    "sound/where_3.mp3",
    "sound/where_4.mp3",
    "sound/where_5.mp3"
];

// 1本にまとめた「遊び方」音声
const howToRuleSound = "sound/rule.mp3";

function fileIdFor(n) {
    return String(n).replace('.', '');
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
}

function alertUser(msg) {
    const status = document.getElementById('statusArea');
    if (status) status.innerText = msg;
    const alertEl = document.getElementById('alertArea');
    if (alertEl) {
        alertEl.innerText = '';
        setTimeout(() => { alertEl.innerText = msg; }, 50);
    }
}

function setStatusLive(on) {
    const s = document.getElementById('statusArea');
    if (s) s.setAttribute('aria-live', on ? 'polite' : 'off');
}

function normalizeJapaneseNums(s) {
    if (!s) return '';
    const mapChars = {
        '０':'0','１':'1','２':'2','３':'3','４':'4','５':'5','６':'6','７':'7','８':'8','９':'9',
        '〇':'0','零':'0','一':'1','二':'2','三':'3','四':'4','五':'5','六':'6','七':'7','八':'8','九':'9'
    };
    let out = s;
    out = out.split('').map(ch => mapChars[ch] !== undefined ? mapChars[ch] : ch).join('');
    const kanaMap = {
        'いち':'1','に':'2','さん':'3','よん':'4','し':'4','ご':'5','ろく':'6','なな':'7','しち':'7','はち':'8','きゅう':'9','く':'9','ぜろ':'0','れい':'0',
        'イチ':'1','ニ':'2','サン':'3','ヨン':'4','シ':'4','ゴ':'5','ロク':'6','ナナ':'7','シチ':'7','ハチ':'8','キュウ':'9','ク':'9','ゼロ':'0'
    };
    Object.keys(kanaMap).sort((a,b)=>b.length-a.length).forEach(k => {
        out = out.replace(new RegExp(k,'g'), kanaMap[k]);
    });
    return out;
}

function parseSpokenNumber(transcript) {
    if (!transcript) return null;
    let normalized = transcript.replace(/[\s、。，,！!？?ー〜～]+/g, '');
    normalized = normalized
        .replace(/^(えっと|ええと|えーと|えと|あのー|あの|うーん|うん|そうだなあ|たぶん|多分)/, '')
        .replace(/(ばんです|番です|ばん|番|です|だと思う|かな|かも|だ)$/, '');
    normalized = normalizeJapaneseNums(normalized);
    normalized = normalized.replace(/点|てん|テン/g, '.');
    if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
    let cleaned = normalized;
    let num = parseFloat(cleaned);
    if ((isNaN(num) || Number.isInteger(num)) && currentCorrectAnswer != null) {
        const expectedFileId = fileIdFor(currentCorrectAnswer);
        const onlyDigits = cleaned.replace(/\./g, '');
        if (onlyDigits === expectedFileId) {
            return currentCorrectAnswer;
        }
    }
    return isNaN(num) ? null : num;
}

// Firebaseの初期化
const firebaseConfig = {
    apiKey: "AIzaSyDwBUd2D1Mt8HlZbh9Mvpi95JP6P0F7S7E",
    authDomain: "gsranking.firebaseapp.com",
    projectId: "gsranking",
    storageBucket: "gsranking.firebasestorage.app",
    messagingSenderId: "876090875752",
    appId: "1:876090875752:web:7841b486506842230ec0dd",
    measurementId: "G-M1Y9F13D2E"
};

firebase.initializeApp(firebaseConfig);
const db = firebase.firestore();

// ==========================================
// 2. アクセシビリティ・操作強化
// ==========================================

function setupGlobalControls() {
    document.body.addEventListener('click', (e) => {
        if (currentAudio && e.target.tagName !== 'BUTTON') {
            stopAllSounds();
        }
    }, true);

    window.addEventListener('keydown', (e) => {
        if (e.code === 'Space' && currentAudio) {
            stopAllSounds();
            e.preventDefault();
        }
    });

    setBackButtonVisible(false);
}

// ==========================================
// 3. モード開始・再生コントロール
// ==========================================

function stopAllSounds(announce = true) {
    playToken++;
    positionListenToken++;
    howtoListenToken++;
    titleListenToken++;
    if (currentAudio) {
        currentAudio.pause();
        currentAudio.currentTime = 0;
        currentAudio = null;
    }
    if (activeRecognition) {
        const r = activeRecognition;
        activeRecognition = null;
        try { r.abort(); } catch (e) { /* ignore */ }
    }
    if (!announce) return;
    const status = document.getElementById("statusArea");
    if (!status) return;
    if (gameMode === "") {
        status.innerText = "音を止めたのだ。モードを選んでね。";
    } else if (gameMode === "howto") {
        status.innerText = "案内を止めたのだ。「もどる」を押すか、声で「もどる」と言ってね。";
    } else if (gameMode === "position") {
        status.innerText = "音を止めたのだ。番号を押すか、番号を言ってね。";
    } else {
        status.innerText = "音を止めたのだ。「もどる」か「終了してスコアを保存」を選んでね。";
    }
}

function playAudio(src, onEnded, onFail) {
    stopAllSounds(false);
    const token = ++playToken;
    const audioEl = getSfxAudioEl();
    audioEl.onended = null;
    audioEl.pause();
    audioEl.currentTime = 0;
    audioEl.src = src;
    currentAudio = audioEl;
    audioEl.play().then(() => {
        if (token !== playToken) return;
        audioEl.onended = () => {
            if (token !== playToken) return;
            if (currentAudio === audioEl) currentAudio = null;
            lastAudioEndedAt = Date.now();
            if (onEnded) onEnded();
        };
    }).catch(err => {
        if (token !== playToken) return;
        console.warn('再生エラー:', src, err);
        if (currentAudio === audioEl) currentAudio = null;
        lastAudioEndedAt = Date.now();
        if (onFail) onFail(err);
    });
}

function playSound(file, callback) {
    playAudio(file, callback, callback);
}

function goHome() {
    stopAllSounds(false);
    gameMode = "";
    answerLocked = true;

    const mode = document.getElementById("modeSelection");
    const howto = document.getElementById("howtoArea");
    const game = document.getElementById("gameArea");
    const ranking = document.getElementById("rankingArea");
    const positionArea = document.getElementById("positionArea");

    if (howto) howto.classList.add("hidden");
    if (game) game.classList.add("hidden");
    if (ranking) ranking.classList.add("hidden");
    if (positionArea) positionArea.classList.add("hidden");
    if (mode) mode.classList.remove("hidden");

    setAnswerButtonsVisible(false);
    setBackButtonVisible(false);
    setStatusLive(true);
    stopRankingRealtime();

    const status = document.getElementById("statusArea");
    if (status) status.innerText = "タイトルに戻ったのだ。モードを選んでね。";
    startTitleListening(0, 100);
}

// 「遊び方」：sound/rule.mp3 を1本再生し、終わったら「もどる」を聞き取る
function startHowToPlay() {
    stopAllSounds(false);
    gameMode = "howto";
    answerLocked = true;

    document.getElementById("modeSelection").classList.add("hidden");
    document.getElementById("howtoArea").classList.remove("hidden");
    setBackButtonVisible(true);
    setStatusLive(true);

    const status = document.getElementById("statusArea");
    if (status) status.innerText = "遊び方を案内中...（画面タップで停止）";

    playSound(howToRuleSound, () => {
        if (gameMode !== "howto") return;
        if (status) status.innerText = "遊び方の案内が終わったのだ。「もどる」と言うと戻れるよ。";
        startHowToListening(0, 100);
    });
}

// 「音の位置の確認」モード
function startPositionCheck() {
    stopAllSounds(false);
    gameMode = "position";
    answerLocked = true;
    document.getElementById("modeSelection").classList.add("hidden");
    document.getElementById("positionArea").classList.remove("hidden");
    setBackButtonVisible(true);
    setStatusLive(false);
    const status = document.getElementById("statusArea");
    if (status) status.innerText = "確かめたい番号を押すか、言ってね。";
    startPositionListening(0, 50);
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

function setBackButtonVisible(show) {
    const b = document.getElementById('backButton');
    if (!b) return;
    b.style.display = show ? 'inline-block' : 'none';
}

function setAnswerButtonsVisible(show) {
    const buttons = document.getElementById('answerButtons');
    if (!buttons) return;
    buttons.classList.toggle('hidden', !show);
}

function inputAnswer(value) {
    if (answerLocked) return;
    setAnswerButtonsVisible(false);
    document.getElementById('currentInput').innerText = String(value);
    checkAnswer(value);
}

function checkSound() {
    const status = document.getElementById("statusArea");
    if (status) status.innerText = "ずんだもんが左右を確認中...（画面タップで停止）";
    playSound("sound/zunda_check.mp3", () => {
        if (status) status.innerText = "準備ができたらモードを選んでね";
        if (gameMode === "") startTitleListening(0, 100);
    });
}

let backHintAnnounced = false;

function announceBackHintOnce(callback) {
    if (backHintAnnounced) {
        callback();
        return;
    }
    backHintAnnounced = true;

    playAudio('sound/return.wav', callback, () => {
        if (typeof window.speechSynthesis === 'undefined') {
            callback();
            return;
        }
        try {
            const msg = new SpeechSynthesisUtterance('困ったときは、いつでも「もどる」と言うと戻れます。');
            msg.lang = 'ja-JP';
            msg.onend = callback;
            msg.onerror = callback;
            window.speechSynthesis.cancel();
            window.speechSynthesis.speak(msg);
        } catch (e) {
            callback();
        }
    });
}

function startPractice() {
    gameMode = "practice";
    score = 0;
    practiceCount = 0;
    practiceCorrect = 0;
    document.getElementById("modeSelection").classList.add("hidden");
    document.getElementById("gameArea").classList.remove("hidden");
    setBackButtonVisible(true);
    setStatusLive(false);
    announceBackHintOnce(() => nextQuestion());
}

function startChampionship() {
    gameMode = "championship";
    score = 0;
    document.getElementById("modeSelection").classList.add("hidden");
    document.getElementById("gameArea").classList.remove("hidden");
    setBackButtonVisible(true);
    setStatusLive(false);
    announceBackHintOnce(() => {
        playSound("sound/start_pro.mp3", () => {
            nextQuestion();
        });
    });
}

// ==========================================
// 4. ゲーム進行ロジック
// ==========================================

function nextQuestion() {
    if (gameMode === "") return;

    if (gameMode === "practice" && practiceCount >= 5) {
        finishPractice();
        return;
    }

    stopAllSounds(false);
    answerLocked = false;

    const randomIndex = Math.floor(Math.random() * ballPositions.length);
    currentCorrectAnswer = ballPositions[randomIndex];

    document.getElementById("statusArea").innerText = "よく聴くのだ...";
    document.getElementById("currentInput").innerText = "-";

    playSound(`sound/quiz_${fileIdFor(currentCorrectAnswer)}.mp3`, () => {
        const randomDoko = whereSounds[Math.floor(Math.random() * whereSounds.length)];
        playSound(randomDoko, () => {
            startAnswerListening();
            setAnswerButtonsVisible(true);
            const hint = document.getElementById('answerModeHint');
            if (hint) hint.innerText = '音声かボタンで答えてね！';
        });
    });
}

function checkAnswer(playerInput) {
    if (answerLocked) return;
    answerLocked = true;

    if (parseFloat(playerInput) === currentCorrectAnswer) {
        if (gameMode === "practice") practiceCorrect++;
        score++;
        if (navigator.vibrate) navigator.vibrate([100, 50, 100]);

        playSound("sound/seikai.mp3", () => {
            if (gameMode === "practice") practiceCount++;
            setTimeout(nextQuestion, 800);
        });
    } else {
        if (navigator.vibrate) navigator.vibrate(500);

        playSound("sound/no.mp3", () => {
            playSound(`sound/answer_${fileIdFor(currentCorrectAnswer)}.mp3`, () => {
                if (gameMode === "practice") {
                    practiceCount++;
                    setTimeout(nextQuestion, 1000);
                } else {
                    endGame();
                }
            });
        });
    }
}

// ==========================================
// 5. 音声入力処理
// ==========================================

async function requestMicrophoneAccess() {
    const status = document.getElementById('statusArea');
    const hint = document.getElementById('answerModeHint');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        return true;
    }

    if (localStorage.getItem('micAllowed') !== '1' && status) {
        status.innerText = 'マイクの許可画面が出たら「サイトへのアクセス時は許可」を選んでね。';
    }

    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach(track => track.stop());
        localStorage.setItem('micAllowed', '1');
        return true;
    } catch (err) {
        console.warn('Microphone permission denied', err);
        alertUser("マイクの許可が必要です。ブラウザの設定で許可するか、ボタンで答えてね。");
        setAnswerButtonsVisible(true);
        if (hint) hint.innerText = 'マイクを許可できない場合、ボタンで答えてね。';
        return false;
    }
}

// 「ゴールボール」と言ってもらう確認（挨拶音声のあとに動く）
function listenForGreetingConfirmation() {
    const status = document.getElementById('statusArea');

    function finishGreeting() {
        if (gameMode !== "") return;
        if (status) status.innerText = '声でもボタンでもモードを選べるのだ。「練習」や「遊び方」と言ってみてね。';
        startTitleListening(0, 100);
    }

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
        finishGreeting();
        return;
    }

    if (status) status.innerText = '「ゴールボール」と言ってみてね！';

    let handled = false;
    const recognition = new SpeechRecognition();
    recognition.lang = 'ja-JP';
    recognition.interimResults = false;
    recognition.maxAlternatives = 5;

    const timeoutId = setTimeout(() => {
        if (handled) return;
        handled = true;
        try { recognition.abort(); } catch (e) { /* ignore */ }
        playSound('sound/standby_ng.wav', finishGreeting);
    }, 6000);

    recognition.onresult = (event) => {
        if (handled) return;
        handled = true;
        clearTimeout(timeoutId);
        const results = event.results[0];
        let matched = false;
        for (let i = 0; i < results.length; i++) {
            const t = (results[i].transcript || '').replace(/\s+/g, '');
            if (/ゴールボール|ごうるぼうる|ごーるぼーる/.test(t)) {
                matched = true;
                break;
            }
        }
        playSound(matched ? 'sound/standby_ok.wav' : 'sound/standby_ng.wav', finishGreeting);
    };

    recognition.onerror = (e) => {
        if (handled) return;
        handled = true;
        clearTimeout(timeoutId);
        console.warn('greeting recognition error', e);
        playSound('sound/standby_ng.wav', finishGreeting);
    };

    recognition.onend = () => {
        if (!handled) {
            handled = true;
            clearTimeout(timeoutId);
            playSound('sound/standby_ng.wav', finishGreeting);
        }
    };

    try {
        recognition.start();
        activeRecognition = recognition;
    } catch (e) {
        console.warn('greeting recognition start error', e);
        if (!handled) {
            handled = true;
            clearTimeout(timeoutId);
            finishGreeting();
        }
    }
}

// 今の挨拶音声（sound/zundamon_greeting_goalball.mp3）をそのまま再生して確認につなぐ
function playGreetingVoice(onComplete) {
    const audioEl = getSfxAudioEl();
    stopAllSounds(false);
    const token = ++playToken;
    audioEl.onended = null;
    audioEl.pause();
    audioEl.currentTime = 0;
    audioEl.src = 'sound/zundamon_greeting_goalball.mp3';
    currentAudio = audioEl;

    audioEl.play().then(() => {
        if (token !== playToken) return;
        greetingAudioPlayed = true;
        audioEl.onended = () => {
            if (token !== playToken) return;
            if (currentAudio === audioEl) currentAudio = null;
            lastAudioEndedAt = Date.now();
            if (onComplete) onComplete();
        };
    }).catch(err => {
        if (token !== playToken) return;
        console.warn('挨拶音声の再生に失敗:', err);
        if (currentAudio === audioEl) currentAudio = null;
        lastAudioEndedAt = Date.now();
        if (onComplete) onComplete();
    });
}

function startInitialGreetingAndMic() {
    if (greetingStarted || gameMode !== "") return;
    greetingStarted = true;
    playGreetingVoice(listenForGreetingConfirmation);
}

// タイトル画面で声からモード等を起動する
function handleTitleVoiceCommand(transcript) {
    const t = (transcript || "").replace(/\s+/g, "");
    if (!t) return false;

    if (/遊び方|あそびかた|ルール/.test(t)) {
        startHowToPlay();
        return true;
    }
    if (/ヘッドホン|左右|音の確認|確認/.test(t) && !/位置/.test(t)) {
        checkSound();
        return true;
    }
    if (/位置|いち|確かめる|たしかめる/.test(t)) {
        startPositionCheck();
        return true;
    }
    if (/止める|とめる|ストップ/.test(t)) {
        stopAllSounds();
        return true;
    }
    if (/練習|れんしゅう/.test(t)) {
        startPractice();
        return true;
    }
    if (/選手権|せんしゅけん|本番|ほんばん/.test(t)) {
        startChampionship();
        return true;
    }
    return false;
}

// タイトル画面の音声聞き取り
async function startTitleListening(retryCount = 0, delayMs = 200) {
    if (gameMode !== "" || currentAudio !== null) return;

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) return;

    if (activeRecognition) {
        const prev = activeRecognition;
        activeRecognition = null;
        try { prev.abort(); } catch (e) { /* ignore */ }
    }

    const listenId = ++titleListenToken;
    const startPlayToken = playToken;
    const isStale = () =>
        listenId !== titleListenToken ||
        startPlayToken !== playToken ||
        gameMode !== "" ||
        currentAudio !== null;

    const recognition = new SpeechRecognition();
    recognition.lang = "ja-JP";
    recognition.interimResults = false;
    recognition.maxAlternatives = 5;

    let gotResult = false;

    const retryOrWait = () => {
        if (isStale() || retryCount >= 10) return;
        setTimeout(() => {
            if (!isStale()) startTitleListening(retryCount + 1, ECHO_GUARD_MS);
        }, 500);
    };

    recognition.onresult = (event) => {
        if (isStale()) return;
        gotResult = true;
        const results = event.results[0];
        for (let i = 0; i < results.length; i++) {
            const alt = results[i].transcript || "";
            if (handleTitleVoiceCommand(alt)) {
                return;
            }
        }
        retryOrWait();
    };

    recognition.onerror = (e) => {
        if (e.error === "aborted") return;
        gotResult = true;
        if (isStale()) return;
        const blocked = e.error === "not-allowed" || e.error === "service-not-allowed" || e.error === "denied";
        if (!blocked) retryOrWait();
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
            console.warn("title recognition start error", e);
        }
    }, delayMs);
}

// 「遊び方」画面で「もどる」を聞き取る
async function startHowToListening(retryCount = 0, delayMs = ECHO_GUARD_MS) {
    if (gameMode !== "howto" || currentAudio !== null) return;

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) return;

    if (activeRecognition) {
        const prev = activeRecognition;
        activeRecognition = null;
        try { prev.abort(); } catch (e) { /* ignore */ }
    }

    const listenId = ++howtoListenToken;
    const startPlayToken = playToken;
    const isStale = () =>
        listenId !== howtoListenToken ||
        startPlayToken !== playToken ||
        gameMode !== "howto" ||
        currentAudio !== null;

    const recognition = new SpeechRecognition();
    recognition.lang = "ja-JP";
    recognition.interimResults = false;
    recognition.maxAlternatives = 5;

    let gotResult = false;

    const retryOrWait = () => {
        if (isStale() || retryCount >= 8) return;
        setTimeout(() => {
            if (!isStale()) startHowToListening(retryCount + 1, ECHO_GUARD_MS);
        }, 500);
    };

    recognition.onresult = (event) => {
        if (isStale()) return;
        gotResult = true;
        const results = event.results[0];
        for (let i = 0; i < results.length; i++) {
            const altNorm = (results[i].transcript || "").replace(/\s+/g, "");
            if (/もどる|戻る|もどって|戻って/.test(altNorm)) {
                goHome();
                return;
            }
        }
        retryOrWait();
    };

    recognition.onerror = (e) => {
        if (e.error === "aborted") return;
        gotResult = true;
        if (isStale()) return;
        const blocked = e.error === "not-allowed" || e.error === "service-not-allowed" || e.error === "denied";
        if (!blocked) retryOrWait();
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
            console.warn("howto recognition start error", e);
        }
    }, delayMs);
}

async function startAnswerListening(retryCount = 0) {
    if (gameMode === "" || answerLocked) return;

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const status = document.getElementById("statusArea");
    const hint = document.getElementById('answerModeHint');
    if (!SpeechRecognition) {
        alertUser("音声認識が利用できません。ボタンで答えてね。");
        setAnswerButtonsVisible(true);
        if (hint) hint.innerText = 'ボタンで番号を選択してね！';
        return;
    }

    const startToken = playToken;
    const isStale = () => startToken !== playToken || gameMode === "" || answerLocked || currentAudio !== null;

    if (status) status.innerText = "どこなのだ？（番号を言ってね）";
    if (hint) hint.innerText = '音声かボタンで答えてね！';

    const permissionGranted = await requestMicrophoneAccess();
    if (!permissionGranted) return;
    if (isStale()) return;

    const recognition = new SpeechRecognition();
    recognition.lang = 'ja-JP';
    recognition.interimResults = false;
    recognition.maxAlternatives = 5;

    let gotResult = false;

    const isEchoWindow = () => {
        return currentAudio !== null || (Date.now() - lastAudioEndedAt) < ECHO_GUARD_MS;
    };

    const retryOrFallback = () => {
        if (gameMode === "" || answerLocked || currentAudio) return;
        if (retryCount < 2) {
            if (status) status.innerText = "聞き取れなかったのだ。もう一度試すのだ...";
            setTimeout(() => startAnswerListening(retryCount + 1), 700);
        } else {
            if (status) status.innerText = "聞き取れなかったのだ。ボタンで回答するか、もう一度挑戦してね。";
            setAnswerButtonsVisible(true);
            if (hint) hint.innerText = 'ボタンで番号を選択してね！';
            playSound('sound/hint.mp3');
        }
    };

    recognition.onresult = (event) => {
        if (answerLocked) return;
        gotResult = true;
        if (isEchoWindow()) {
            setTimeout(() => startAnswerListening(retryCount), 300);
            return;
        }
        const results = event.results[0];
        for (let i = 0; i < results.length; i++) {
            const alt = results[i].transcript || '';
            const altNorm = alt.replace(/\s+/g, '');
            if (/もどる|戻る|もどって|戻って/.test(altNorm)) {
                goHome();
                return;
            }
            const num = parseSpokenNumber(alt);
            if (num !== null) {
                document.getElementById("currentInput").innerText = String(num);
                checkAnswer(num);
                return;
            }
        }
        retryOrFallback();
    };

    recognition.onerror = (e) => {
        if (e.error === 'aborted') return;
        gotResult = true;
        if (currentAudio || answerLocked) return;
        const blocked = e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'denied';
        if (retryCount < 2 && !blocked) {
            setTimeout(() => startAnswerListening(retryCount + 1), 700);
        } else {
            setAnswerButtonsVisible(true);
            if (hint) hint.innerText = 'ボタンで番号を選択してね！';
            if (blocked) {
                alertUser("マイクの許可が必要です。ブラウザの設定で許可するか、ボタンで答えてね。");
            } else {
                if (status) status.innerText = "聞き取れなかったのだ。ボタンで回答するか、もう一度挑戦してね。";
                playSound('sound/hint.mp3');
            }
        }
    };

    recognition.onend = () => {
        const wasActive = activeRecognition === recognition;
        if (wasActive) activeRecognition = null;
        if (wasActive && !gotResult) {
            gotResult = true;
            retryOrFallback();
        }
    };

    setTimeout(() => {
        if (isStale()) return;
        try {
            recognition.start();
            activeRecognition = recognition;
        } catch (e) {
            console.warn('recognition start error', e);
            setAnswerButtonsVisible(true);
            if (hint) hint.innerText = 'ボタンで番号を選択してね！';
        }
    }, ECHO_GUARD_MS);
}

async function startPositionListening(retryCount = 0, delayMs = ECHO_GUARD_MS) {
    if (gameMode !== "position") return;

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const status = document.getElementById("statusArea");
    const hint = document.getElementById("positionHint");
    if (!SpeechRecognition) {
        if (hint) hint.innerText = "このブラウザは音声認識に対応していません。番号ボタンを押してください。";
        return;
    }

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
        if (isStale()) return;
        setTimeout(() => {
            if (!isStale()) startPositionListening(retryCount + 1, ECHO_GUARD_MS);
        }, 400);
    };

    recognition.onresult = (event) => {
        if (isStale()) return;
        gotResult = true;
        if (isEchoWindow()) {
            setTimeout(() => {
                if (!isStale()) startPositionListening(retryCount, ECHO_GUARD_MS);
            }, 300);
            return;
        }
        const results = event.results[0];
        for (let i = 0; i < results.length; i++) {
            const alt = results[i].transcript || "";
            const altNorm = alt.replace(/\s+/g, "");
            if (/もどる|戻る|もどって|戻って/.test(altNorm)) {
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
    }, delayMs);
}

function startVoiceInput() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) return;
    const recognition = new SpeechRecognition();
    recognition.lang = 'ja-JP';
    recognition.interimResults = false;
    recognition.maxAlternatives = 3;
    recognition.onresult = (event) => {
        const t = event.results[0][0].transcript || '';
        if (/もどる|戻る|もどって|戻って/.test(t.replace(/\s+/g,''))) {
            goHome();
            return;
        }
        document.getElementById("nameInput").value = t.slice(0, NAME_MAX_LENGTH);
    };
    recognition.onerror = (e) => { console.error('Voice input error', e); };
    try { recognition.start(); } catch (e) { console.warn('Voice input start error', e); }
}

// ==========================================
// 6. 終了処理・ランキング
// ==========================================

function finishPractice() {
    document.getElementById("statusArea").innerText = "練習終了！お疲れ様なのだ！";
    playSound("sound/training_otsukare.wav", () => {
        setTimeout(() => { location.reload(); }, 4000);
    });
}

function onRankingScreen() {
    const ranking = document.getElementById('rankingArea');
    return !!ranking && !ranking.classList.contains('hidden');
}

function endGame() {
    stopAllSounds(false);
    gameMode = "";
    answerLocked = true;
    scoreSubmitted = false;
    setAnswerButtonsVisible(false);
    setStatusLive(true);
    document.getElementById("gameArea").classList.add("hidden");
    document.getElementById("rankingArea").classList.remove("hidden");
    document.getElementById("finalScore").innerText = score;
    document.getElementById("scoreSubmitArea").style.display = "block";
    const submitBtn = document.querySelector('#scoreSubmitArea button[onclick="submitScore()"]');
    if (submitBtn) submitBtn.disabled = false;
    loadRanking();
    startRankingRealtime();
    announceNamePromptAndListen();
}

function announceNamePromptAndListen() {
    function announceSubmitPromptThenListen() {
        if (!onRankingScreen() || scoreSubmitted) return;
        const rankingStatus = document.getElementById('rankingStatus');
        if (rankingStatus) rankingStatus.innerText = '「送信」と言うとスコアを送れるのだ！';

        if (typeof window.speechSynthesis === 'undefined') {
            listenForSubmitCommand();
            return;
        }
        try {
            const msg = new SpeechSynthesisUtterance('送信、と言うと送信できます。');
            msg.lang = 'ja-JP';
            msg.onend = () => listenForSubmitCommand();
            msg.onerror = () => listenForSubmitCommand();
            window.speechSynthesis.cancel();
            window.speechSynthesis.speak(msg);
        } catch (e) {
            console.warn('送信案内のTTSに失敗', e);
            listenForSubmitCommand();
        }
    }

    function listenForSubmitCommand(tries = 0) {
        if (!onRankingScreen() || scoreSubmitted || tries > 4) return;
        const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRecognition) return;

        const recognition = new SpeechRecognition();
        recognition.lang = 'ja-JP';
        recognition.interimResults = false;
        recognition.maxAlternatives = 3;

        recognition.onresult = (event) => {
            const t = (event.results[0][0].transcript || '').replace(/\s+/g, '');
            if (/もどる|戻る|もどって|戻って/.test(t)) {
                goHome();
                return;
            }
            if (/送信|そうしん/.test(t)) {
                submitScore();
                return;
            }
            listenForSubmitCommand(tries + 1);
        };
        recognition.onerror = (e) => {
            console.warn('送信コマンドの音声認識エラー', e);
            if (e.error === 'no-speech') {
                setTimeout(() => listenForSubmitCommand(tries + 1), 500);
            }
        };
        recognition.onend = () => {
            if (activeRecognition === recognition) activeRecognition = null;
        };

        try {
            recognition.start();
            activeRecognition = recognition;
        } catch (e) {
            console.warn('送信コマンドの音声認識開始エラー', e);
        }
    }

    function startListening() {
        if (!onRankingScreen()) return;
        const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        const nameInput = document.getElementById('nameInput');
        if (!SpeechRecognition || !nameInput) return;

        const recognition = new SpeechRecognition();
        recognition.lang = 'ja-JP';
        recognition.interimResults = false;
        recognition.maxAlternatives = 3;

        recognition.onresult = (event) => {
            const t = event.results[0][0].transcript || '';
            if (/もどる|戻る|もどって|戻って/.test(t.replace(/\s+/g, ''))) {
                goHome();
                return;
            }
            nameInput.value = t.slice(0, NAME_MAX_LENGTH);
            setTimeout(() => {
                announceSubmitPromptThenListen();
            }, 1000);
        };
        recognition.onerror = (e) => {
            console.warn('名前の音声認識エラー', e);
        };
        recognition.onend = () => {
            if (activeRecognition === recognition) activeRecognition = null;
        };

        try {
            recognition.start();
            activeRecognition = recognition;
        } catch (e) {
            console.warn('名前の音声認識開始エラー', e);
        }
    }

    playAudio('sound/name_prompt.wav', startListening, () => {
        try {
            const msg = new SpeechSynthesisUtterance('スコアを残すので、コートネームを言ってください。');
            msg.lang = 'ja-JP';
            msg.onend = startListening;
            msg.onerror = startListening;
            window.speechSynthesis.cancel();
            window.speechSynthesis.speak(msg);
        } catch (e) {
            console.warn('名前プロンプトのTTSも失敗', e);
            startListening();
        }
    });
}

async function submitScore() {
    if (scoreSubmitted) return;
    const status = document.getElementById("statusArea");
    const submitBtn = document.querySelector('#scoreSubmitArea button[onclick="submitScore()"]');
    try {
        const name = (document.getElementById("nameInput").value || "").trim().slice(0, NAME_MAX_LENGTH) || "ななし";
        scoreSubmitted = true;
        if (status) status.innerText = "スコアを送信しています...";
        if (submitBtn) submitBtn.disabled = true;
        await db.collection("rankings").add({
            name: name,
            score: score,
            timestamp: firebase.firestore.FieldValue.serverTimestamp()
        });
        if (status) status.innerText = "スコアを送信しました。ありがとう！";
        document.getElementById("scoreSubmitArea").style.display = "none";
        loadRanking();
        announceScoreAndRank();
    } catch (err) {
        console.error('submitScore error', err);
        scoreSubmitted = false;
        alertUser(`送信に失敗しました: ${err.message || err}`);
        if (submitBtn) submitBtn.disabled = false;
    }
}

async function announceScoreAndRank() {
    try {
        const higherSnap = await db.collection("rankings").where("score", ">", score).get();
        const rank = higherSnap.size + 1;

        if (typeof window.speechSynthesis === 'undefined') return;
        const msg = new SpeechSynthesisUtterance(`あなたのスコアは${score}点、順位は${rank}位です。`);
        msg.lang = 'ja-JP';
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(msg);
    } catch (e) {
        console.warn('順位の読み上げに失敗しました', e);
    }
}

function renderRanking(snapshot) {
    let html = '<h3>TOP 10</h3>';
    let rank = 1;
    snapshot.forEach(doc => {
        const data = doc.data();
        const name = escapeHtml(data.name || 'ななし');
        const points = (data.score !== undefined && data.score !== null) ? escapeHtml(data.score) : '-';
        const time = data.timestamp && data.timestamp.toDate ? escapeHtml(data.timestamp.toDate().toLocaleString()) : '';
        html += `<div class="rank-row"><div><div class="rank-name">${rank}位 ${name}</div><div class="rank-time">${time}</div></div><div class="rank-points">${points}点</div></div>`;
        rank++;
    });
    return { html: html, count: rank - 1 };
}

async function loadRanking() {
    const statusEl = document.getElementById('rankingStatus');
    const listEl = document.getElementById('rankingList');
    if (statusEl) statusEl.innerText = 'ランキングを読み込んでいます...';
    if (listEl) listEl.innerHTML = '';
    try {
        const snapshot = await db.collection("rankings").orderBy("score", "desc").limit(10).get();
        if (!snapshot || snapshot.empty) {
            if (statusEl) statusEl.innerText = 'ランキングはまだ記録がありません。';
            return;
        }
        const r = renderRanking(snapshot);
        if (listEl) listEl.innerHTML = r.html;
        if (statusEl) statusEl.innerText = `読み込み完了: 上位 ${r.count} 件を表示`;
    } catch (err) {
        console.error('loadRanking error', err);
        if (statusEl) statusEl.innerText = `ランキングの取得に失敗しました: ${err.message || err}`;
        if (listEl) listEl.innerHTML = '';
    }
}

function startRankingRealtime() {
    if (rankingsUnsub) return;
    const statusEl = document.getElementById('rankingStatus');
    const listEl = document.getElementById('rankingList');
    if (statusEl) statusEl.innerText = 'ランキングをリアルタイムで購読中...';
    rankingsUnsub = db.collection('rankings').orderBy('score','desc').limit(10)
        .onSnapshot(snapshot => {
            if (!snapshot || snapshot.empty) {
                if (statusEl) statusEl.innerText = 'ランキングはまだ記録がありません。';
                if (listEl) listEl.innerHTML = '';
                return;
            }
            const r = renderRanking(snapshot);
            if (listEl) listEl.innerHTML = r.html;
            if (statusEl) statusEl.innerText = `リアルタイム更新: 上位 ${r.count} 件`;
        }, err => {
            console.error('onSnapshot error', err);
            if (statusEl) statusEl.innerText = `リアルタイム購読エラー: ${err.message || err}`;
        });
}

function stopRankingRealtime() {
    if (rankingsUnsub) {
        try { rankingsUnsub(); } catch (e) { console.warn('ランキング購読解除エラー', e); }
        rankingsUnsub = null;
    }
    const statusEl = document.getElementById('rankingStatus');
    if (statusEl) statusEl.innerText = 'ランキング購読停止';
}

function testFirestoreConnection() {
    const status = document.getElementById("statusArea");
    if (!db) {
        console.error('Firestore not initialized');
        if (status) status.innerText = 'Firestore未初期化';
        return;
    }
    db.collection('rankings').limit(1).get().then(() => {
        console.log('Firestore: connection OK');
        if (status && gameMode !== "") {
            const prev = status.innerText;
            status.innerText = 'ランキング接続 OK';
            setTimeout(() => { if (status && gameMode !== "") status.innerText = prev; }, 2000);
        }
    }).catch(err => {
        console.error('Firestore connection error', err);
        if (status && gameMode !== "") {
            status.innerText = `Firestore 接続エラー: ${err.message || err}`;
        }
    });
}

window.addEventListener('load', () => {
    setupGlobalControls();
    testFirestoreConnection();

    // ページ開いた直後に挨拶音声＋「ゴールボール」確認を試みる
    startInitialGreetingAndMic();

    // ブラウザ側の自動再生制限で止まった場合でも、最初の画面タップ/キー操作で挨拶音声から動かす
    const kickOffOnFirstAction = () => {
        if (gameMode === "" && !greetingAudioPlayed && !currentAudio) {
            greetingStarted = true;
            playGreetingVoice(listenForGreetingConfirmation);
        } else if (gameMode === "" && !activeRecognition && !currentAudio) {
            startTitleListening(0, 50);
        }
        document.removeEventListener('pointerdown', kickOffOnFirstAction);
        window.removeEventListener('keydown', kickOffOnFirstAction);
    };
    document.addEventListener('pointerdown', kickOffOnFirstAction, { passive: true });
    window.addEventListener('keydown', kickOffOnFirstAction);
});