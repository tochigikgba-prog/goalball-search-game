// ==========================================
// 1. 初期設定・変数
// ==========================================
// グローバルエラー表示（デバッグ用）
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
const ECHO_GUARD_MS = 500;    // 音声終了直後、この時間内の認識結果は誤認識とみなして無視する
const NAME_MAX_LENGTH = 20;   // ランキングに登録できる名前の最大文字数

let playToken = 0;            // 音声再生の世代番号。止められた古い再生のコールバックを無効にする
let positionListenToken = 0;  // 「音の位置を確かめる」モードで音声認識を再開するための世代番号
let answerLocked = true;      // 回答受付中でないとき true（二重回答・古いマイクの暴発を防ぐ）
let scoreSubmitted = false;   // スコアの二重送信を防ぐ
let preMicRunning = false;    // 最初のマイク確認の二重起動を防ぐ

// iOS Safariは「新しいAudioオブジェクトを作り続ける」と一定数を超えたところで
// 再生がエラーも出さず静かに失敗することがある（既知の制限）。
// これを避けるため、毎回 new Audio() するのではなく、1つの要素を使い回す。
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

// ファイル名用にインデックスを正規化（4.5 -> 45 など）
function fileIdFor(n) {
    return String(n).replace('.', '');
}

// HTMLに埋め込む文字列を安全にする（ランキングの名前は誰でも書き込めるため必須）
function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
}

// 重要なエラーを画面表示＋スクリーンリーダーにも確実に伝える
function alertUser(msg) {
    const status = document.getElementById('statusArea');
    if (status) status.innerText = msg;
    const alertEl = document.getElementById('alertArea');
    if (alertEl) {
        alertEl.innerText = '';
        setTimeout(() => { alertEl.innerText = msg; }, 50);
    }
}

// ゲーム中は、スクリーンリーダーの読み上げが出題音声に重ならないようにする
function setStatusLive(on) {
    const s = document.getElementById('statusArea');
    if (s) s.setAttribute('aria-live', on ? 'polite' : 'off');
}

// 音声テキストを正規化して数字に変換する（成功->number, 失敗->null）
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
    // 「えーと」「ごばん」「よんです」など、数字の前後につく言葉を取り除く
    normalized = normalized
        .replace(/^(えっと|ええと|えーと|えと|あのー|あの|うーん|うん|そうだなあ|たぶん|多分)/, '')
        .replace(/(ばんです|番です|ばん|番|です|だと思う|かな|かも|だ)$/, '');
    normalized = normalizeJapaneseNums(normalized);
    // 「てん」は2文字なので、文字クラス [点てんテン] ではなく選択肢として書く
    // （文字クラスだと「4てん5」が「4..5」になり、4.5 が 4 と読まれてしまう）
    normalized = normalized.replace(/点|てん|テン/g, '.');
    // 数字と小数点だけになった場合にだけ答えとして扱う。
    // 無関係な発話の中の「に」「ご」などを数字と誤認識しないため。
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
// 2. アクセシビリティ・スマホ操作強化
// ==========================================

function setupGlobalControls() {
    // A. 画面全体のタップ対応（スマホ・PC共通）
    document.body.addEventListener('click', (e) => {
        // 音が鳴っている時、かつボタン以外の場所を触ったら停止
        if (currentAudio && e.target.tagName !== 'BUTTON') {
            console.log("画面タップで停止したのだ！");
            stopAllSounds();
        }
    }, true);

    // B. キーボード対応（PC用：スペースキーで停止）
    window.addEventListener('keydown', (e) => {
        if (e.code === 'Space' && currentAudio) {
            console.log("スペースキーで停止したのだ！");
            stopAllSounds();
            e.preventDefault(); // 画面スクロール防止
        }
    });
    // 初期状態ではトップなので戻るボタンを非表示にする
    setBackButtonVisible(false);
}

// ==========================================
// 3. モード開始・再生コントロール
// ==========================================

// announce=false のときはメッセージを書き換えない（内部の音声切り替え用）
// ボタンの onclick="stopAllSounds()" は引数なしなので announce=true になる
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

// 音声を1つ再生する共通関数
// onEnded: 最後まで再生できたとき / onFail: 再生に失敗したとき
// 途中で止められた(stopAllSoundsや別の再生に切り替わった)場合はどちらも呼ばない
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
        if (token !== playToken) return; // 止められたことによるエラーは無視する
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
    const game = document.getElementById("gameArea");
    const ranking = document.getElementById("rankingArea");
    if (game) game.classList.add("hidden");
    const positionArea = document.getElementById("positionArea");
    if (ranking) ranking.classList.add("hidden");
    if (positionArea) positionArea.classList.add("hidden");
    if (mode) mode.classList.remove("hidden");
    setAnswerButtonsVisible(false);
    setBackButtonVisible(false);
    setStatusLive(true);
    stopRankingRealtime();
    const status = document.getElementById("statusArea");
    if (status) status.innerText = "タイトルに戻ったのだ。モードを選んでね。";
}

// 「音の位置を確かめる」モード：本番と同じ音(quiz_X)を聞いたあと、答え(answer_X)を読み上げる
function startPositionCheck() {
    stopAllSounds(false);
    gameMode = "position";
    answerLocked = true; // 回答は受け付けない
    document.getElementById("modeSelection").classList.add("hidden");
    document.getElementById("positionArea").classList.remove("hidden");
    setBackButtonVisible(true);
    setStatusLive(false);
    const status = document.getElementById("statusArea");
    if (status) status.innerText = "確かめたい番号を押すか、言ってね。";
    // 画面を開いた直後は待機時間を短くしてすぐ聞き取りを始める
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
    });
}

let backHintAnnounced = false; // 「もどる」の案内をこのセッションで既に話したか

// 「もどる」と言えば戻れることを、最初の一回だけ音声で案内する
// 1. 録音済みのreturn.wavを再生 → 2. 失敗したらTTSで代用
function announceBackHintOnce(callback) {
    if (backHintAnnounced) {
        console.log('[戻る案内] 既にこのセッションで案内済みのためスキップ');
        callback();
        return;
    }
    backHintAnnounced = true;
    console.log('[戻る案内] sound/return.wav の再生を試みます');

    playAudio('sound/return.wav', callback, (err) => {
        console.warn('[戻る案内] return.wav の再生に失敗、TTSにフォールバックします:', err);
        if (typeof window.speechSynthesis === 'undefined') {
            console.warn('[戻る案内] このブラウザは音声合成(speechSynthesis)に非対応です');
            callback();
            return;
        }
        try {
            const msg = new SpeechSynthesisUtterance('困ったときは、いつでも「もどる」と言うと戻れます。');
            msg.lang = 'ja-JP';
            msg.onend = callback;
            msg.onerror = (e) => { console.warn('[戻る案内] TTSのonerror', e); callback(); };
            window.speechSynthesis.cancel();
            window.speechSynthesis.speak(msg);
        } catch (e) {
            console.warn('[戻る案内] TTSも失敗', e);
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
    // 「もどる」や終了のあとに、待ち状態だった処理が動き出さないようにする
    if (gameMode === "") return;

    if (gameMode === "practice" && practiceCount >= 5) {
        finishPractice();
        return;
    }

    // 前の問題のマイクが万一残っていた場合に備え、念のため確実に止めておく
    stopAllSounds(false);
    answerLocked = false;

    const randomIndex = Math.floor(Math.random() * ballPositions.length);
    currentCorrectAnswer = ballPositions[randomIndex];
    
    document.getElementById("statusArea").innerText = "よく聴くのだ...";
    document.getElementById("currentInput").innerText = "-"; 

    // 1. 試合セット（quiz_X.mp3）を再生
    playSound(`sound/quiz_${fileIdFor(currentCorrectAnswer)}.mp3`, () => {
        // 2. 終わったらランダムに「どこ？」を再生
        const randomDoko = whereSounds[Math.floor(Math.random() * whereSounds.length)];
        playSound(randomDoko, () => {
            // 3. マイク起動
            startAnswerListening();
            setAnswerButtonsVisible(true);
            const hint = document.getElementById('answerModeHint');
            if (hint) hint.innerText = '音声かボタンで答えてね！';
        });
    });
}

function checkAnswer(playerInput) {
    // 音声とボタンが同時に答えても1回しか採点しない
    if (answerLocked) return;
    answerLocked = true;

    if (parseFloat(playerInput) === currentCorrectAnswer) {
        if (gameMode === "practice") practiceCorrect++;
        score++;
        // 正解時のバイブレーション（スマホのみ）
        if (navigator.vibrate) navigator.vibrate([100, 50, 100]);
        
        playSound("sound/seikai.mp3", () => {
            if (gameMode === "practice") practiceCount++;
            setTimeout(nextQuestion, 800);
        });
    } else {
        // 不正解時のバイブレーション（スマホのみ）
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
    const hint = document.getElementById('answerModeHint');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        return true;
    }

    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach(track => track.stop());
        return true;
    } catch (err) {
        console.warn('Microphone permission denied', err);
        alertUser("マイクの許可が必要です。ブラウザの設定で許可するか、ボタンで答えてね。");
        setAnswerButtonsVisible(true);
        if (hint) hint.innerText = 'マイクを許可できない場合、ボタンで答えてね。';
        return false;
    }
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

    // この関数が動いている間に別の音声へ切り替わった（回答済み・もどる等）かを判定するための印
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

    let gotResult = false; // 結果またはエラーを受け取ったか（onendでの二重処理防止）

    // 直前の音声（説明・正解/不正解の声）のスピーカー音をマイクが拾って
    // 誤認識してしまう「音声フィードバック」を防ぐためのガード
    const isEchoWindow = () => {
        return currentAudio !== null || (Date.now() - lastAudioEndedAt) < ECHO_GUARD_MS;
    };

    // 聞き取れなかったとき：2回までやり直し、それでもだめならボタン回答に切り替える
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
            // エコーの可能性があるため無視する。ただし、聞き取りが止まったままにならないよう再開する
            console.warn('エコーの可能性があるため認識結果を無視しました');
            setTimeout(() => startAnswerListening(retryCount), 300);
            return;
        }
        const results = event.results[0];
        for (let i = 0; i < results.length; i++) {
            const alt = results[i].transcript || '';
            const altNorm = alt.replace(/\s+/g, '');
            // check for 'もどる' command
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
        if (e.error === 'aborted') {
            // 次の音声に切り替えるために意図的に止めた時に出るだけなので、正常な動作
            console.log('[音声認識] 次に進むためマイクを停止しました(正常)');
            return;
        }
        console.error('Recognition error', e);
        gotResult = true;
        if (currentAudio || answerLocked) return; // 既に次の場面に進んでいるので何もしない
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
                playSound('sound/hint.mp3'); // 画面を見ていない人にも、ボタンで答えられると伝える
            }
        }
    };

    recognition.onend = () => {
        const wasActive = activeRecognition === recognition;
        if (wasActive) activeRecognition = null;
        // 結果もエラーも来ないまま終わった場合（iPhoneなどで起きる）は、聞き取れなかった扱いにする
        // stopAllSounds() で意図的に止めた場合は activeRecognition が外れているので wasActive=false になる
        if (wasActive && !gotResult) {
            gotResult = true;
            retryOrFallback();
        }
    };

    // 直前の音声の余韻(エコー)が収まるのを少し待ってからマイクを起動する
    setTimeout(() => {
        // 待っている間に別の音声が始まった・回答済み・戻った場合は起動しない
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
    // 進行中の音声・マイク・待ち状態の次の問題をすべて止める
    stopAllSounds(false);
    gameMode = "";
    answerLocked = true;
    scoreSubmitted = false;
    setAnswerButtonsVisible(false);
    setStatusLive(true);
    document.getElementById("gameArea").classList.add("hidden");
    document.getElementById("rankingArea").classList.remove("hidden");
    document.getElementById("finalScore").innerText = score;
    // 常にスコア送信エリアを表示（選手権モードでも保存できるように）
    document.getElementById("scoreSubmitArea").style.display = "block";
    // 前回の送信で無効になったままの送信ボタンを戻す
    const submitBtn = document.querySelector('#scoreSubmitArea button[onclick="submitScore()"]');
    if (submitBtn) submitBtn.disabled = false;
    loadRanking();
    startRankingRealtime();
    // ボタンを押さなくても、ずんだもんが呼びかけてそのまま名前を聞き取る
    announceNamePromptAndListen();
}

// スコア確定時に「名前を言うのだ」と呼びかけ、終わったら自動でマイクを起動する
function announceNamePromptAndListen() {
    // 「送信、と言うと送れるのだ！」と音声で案内してから、送信コマンドの聞き取りを始める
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

    // 名前を聞き取った後、続けて「送信」と言うのを待つ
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
            // 「送信」でも「もどる」でもなければ、もう一度「送信」待ちに戻る
            listenForSubmitCommand(tries + 1);
        };
        recognition.onerror = (e) => {
            console.warn('送信コマンドの音声認識エラー', e);
            // 無言だったときは、数回までやり直す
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
        if (!onRankingScreen()) return; // 既にタイトルへ戻っていたら何もしない
        const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        const nameInput = document.getElementById('nameInput');
        if (!SpeechRecognition || !nameInput) return; // 非対応環境ではボタンからの手入力のみ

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
            // 名前を聞き取ったら、1秒待ってから「送信と言ってね」と音声案内し、聞き取りを開始する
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

    // 1. 録音済みの呼びかけ音声を試す → 2. 無ければ音声合成(TTS)で代用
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
            startListening(); // 呼びかけ音声が全滅してもマイクだけは起動する
        }
    });
}

async function submitScore() {
    if (scoreSubmitted) return; // 音声とボタンの二重送信を防ぐ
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

// 送信したスコアと、自分が何位だったかを音声で読み上げる
async function announceScoreAndRank() {
    try {
        // 自分より高いスコアの人数を数えて、+1すれば順位になる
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

// ランキングのHTMLを作る（名前は誰でも書き込めるので必ずエスケープする）
function renderRanking(snapshot) {
    let html = '<h3>TOP 10</h3>';
    let rank = 1;
    snapshot.forEach(doc => {
        const data = doc.data();
        const name = escapeHtml(data.name || 'ななし');
        const points = (data.score !== undefined && data.score !== null) ? escapeHtml(data.score) : '-';
        const time = data.timestamp && data.timestamp.toDate ? escapeHtml(data.timestamp.toDate().toLocaleString()) : '';
        // 見た目は style.css の .rank-row などで決まる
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

// ==========================================
// リアルタイム購読（onSnapshot）
// ==========================================
function startRankingRealtime() {
    if (rankingsUnsub) return; // 既に購読中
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

// Firestore接続テスト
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

// ==========================================
// トップでマイクを先に許可させるための処理
// ==========================================
// 指定した音声を再生し、失敗したら本当に次の手段へフォールバックする
// onDone: 再生が最後まで終わった（または全フォールバックが尽きた）時に呼ばれる
function playGreetingWithFallback(onDone) {
    // 1. wavを試す → 2. 失敗したらmp3を試す → 3. それも失敗したら音声合成(TTS)
    playAudio('sound/zundamon_greeting_goalball.wav', onDone, () => {
        playAudio('sound/zundamon_greeting_goalball.mp3', onDone, () => {
            try {
                const msg = new SpeechSynthesisUtterance('ゴールボールサーチゲームです。声で合図をすると遊べます。まずは「ゴールボール」と言ってみてください。');
                msg.lang = 'ja-JP';
                msg.onend = () => { if (onDone) onDone(); };
                msg.onerror = () => { if (onDone) onDone(); };
                window.speechSynthesis.cancel();
                window.speechSynthesis.speak(msg);
            } catch (e) {
                console.warn('TTSフォールバックも失敗', e);
                if (onDone) onDone();
            }
        });
    });
}

// 挨拶の後、実際に「ゴールボール」と言ってもらえるか確認する
// 認識できてもできなくても、最終的には必ずセットアップを完了させる（詰まらせない）
function listenForGreetingConfirmation() {
    const status = document.getElementById('statusArea');
    const btn = document.getElementById('preMicBtn');

    function finishSetup() {
        localStorage.setItem('micAllowed', '1');
        if (status) status.innerText = 'マイクの許可が確認できました。モードを選んでね。';
        if (btn) btn.style.display = 'none';
        // モードを選ぶ前に、ここで先に「もどる」の案内を済ませておく
        // （モード選択後だとクイズ開始が毎回遅れてしまうため）
        announceBackHintOnce(() => {});
    }

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
        // この端末では音声認識自体が使えないので、確認はスキップしてそのまま完了
        finishSetup();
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
        playSound('sound/standby_ng.wav', finishSetup);
    }, 6000); // 6秒待っても発話が確認できなければNG扱い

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
        playSound(matched ? 'sound/standby_ok.wav' : 'sound/standby_ng.wav', finishSetup);
    };

    recognition.onerror = (e) => {
        if (handled) return;
        handled = true;
        clearTimeout(timeoutId);
        console.warn('greeting recognition error', e);
        playSound('sound/standby_ng.wav', finishSetup);
    };

    recognition.onend = () => {
        // 何も検出されないまま終了した場合の保険
        if (!handled) {
            handled = true;
            clearTimeout(timeoutId);
            playSound('sound/standby_ng.wav', finishSetup);
        }
    };

    try {
        recognition.start();
    } catch (e) {
        console.warn('recognition start error', e);
        if (!handled) {
            handled = true;
            clearTimeout(timeoutId);
            finishSetup();
        }
    }
}

async function handlePreMicClick() {
    if (preMicRunning) return; // 二重起動防止
    preMicRunning = true;
    const btn = document.getElementById('preMicBtn');
    const status = document.getElementById('statusArea');
    if (btn) btn.disabled = true;
    if (status) status.innerText = 'マイクの許可を確認しています...';

    // 重要: マイク許可(getUserMediaのダイアログ待ち)と音声再生を"同時に"開始する。
    // await で直列に待ってから再生すると、クリックした瞬間の「ユーザー操作」扱いが
    // 切れてしまい、ブラウザ（特にiPhone Safari）が音声再生をブロックすることがある。
    const micPromise = requestMicrophoneAccess();
    const audioDonePromise = new Promise((resolve) => {
        playGreetingWithFallback(resolve);
    });

    // マイク許可の結果と、挨拶音声の再生完了の両方を待ってから次に進む
    const [ok] = await Promise.all([micPromise, audioDonePromise]);
    preMicRunning = false;

    if (ok) {
        // マイクが許可できていれば、実際に「ゴールボール」と言ってもらって確認する
        listenForGreetingConfirmation();
    } else {
        if (status) status.innerText = 'マイクの許可が確認できませんでした。ボタンでも遊べます。';
        if (btn) btn.disabled = false;
    }
}

// 読み込み完了時の初期化
window.addEventListener('load', () => {
    setupGlobalControls();
    testFirestoreConnection();

    try {
        const pre = document.getElementById('preMicBtn');
        if (pre) {
            // touchstart は付けない：画面をスクロールしようと触っただけで起動してしまうため。
            // ボタンの onclick（クリック）でスマホのタップにも対応できる。
            if (!pre.getAttribute('onclick')) {
                pre.addEventListener('click', handlePreMicClick);
            }
            const allowed = localStorage.getItem('micAllowed');
            if (allowed === '1') {
                pre.style.display = 'none';
            }
        }
    } catch (e) {
        console.warn('preMic init error', e);
    }
});