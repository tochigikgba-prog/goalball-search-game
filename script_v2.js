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
let currentAudio = null; // 現在再生中の音声を保持
let audioPlaybackId = 0;
let rankingsUnsub = null; // リアルタイム購読の解除関数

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
const beginnerBallPositions = [0, 4.5, 9];
const intermediateBallPositions = [0, 3, 4.5, 6, 9];
let currentBallPositions = ballPositions;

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
// 2. アクセシビリティ・スマホ操作強化（新機能なのだ！）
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

function stopAllSounds() {
    audioPlaybackId++;
    const audioEl = currentAudio;
    currentAudio = null;
    if (audioEl) {
        audioEl.onended = null;
        audioEl.pause();
        audioEl.currentTime = 0;
    }
    const speech = window.speechSynthesis;
    if (speech && (speech.speaking || speech.pending)) speech.cancel();
    const status = document.getElementById("statusArea");
    if (status && gameMode === "") {
        status.innerText = "音を止めたのだ。モードを選んでね。";
    }
}

function goHome() {
    stopAllSounds();
    gameMode = "";
    hideModeNavigationButtons();
    const mode = document.getElementById("modeSelection");
    const game = document.getElementById("gameArea");
    const ranking = document.getElementById("rankingArea");
    if (game) game.classList.add("hidden");
    if (ranking) ranking.classList.add("hidden");
    if (mode) mode.classList.remove("hidden");
    document.getElementById("modeTitle").classList.add("hidden");
    setBackButtonVisible(false);
    setAnswerButtonsVisible(false);
    stopRankingRealtime();
    const status = document.getElementById("statusArea");
    if (status) status.innerText = "タイトルに戻ったのだ。モードを選んでね。";
}

function setBackButtonVisible(show) {
    const b = document.getElementById('backButton');
    if (!b) return;
    b.style.display = show ? 'inline-block' : 'none';
}

function setModeTitle(title) {
    const titleEl = document.getElementById("modeTitle");
    titleEl.textContent = title;
    titleEl.classList.remove("hidden");
}

function setAnswerButtonsVisible(show) {
    const buttons = document.getElementById('answerButtons');
    if (!buttons) return;
    buttons.classList.toggle('hidden', !show);
}

function renderAnswerButtons(positions) {
    const buttons = document.getElementById('answerButtons');
    if (!buttons) return;

    buttons.replaceChildren();
    positions.forEach(position => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = String(position);
        button.onclick = () => inputAnswer(position);
        buttons.appendChild(button);
    });
}

function setPracticeSoundButtonsVisible(show) {
    const buttons = document.getElementById('practiceSoundButtons');
    if (!buttons) return;
    buttons.classList.toggle('hidden', !show);
}

function isFiveQuestionMode() {
    return gameMode === "beginner" || gameMode === "intermediate";
}

function hideModeNavigationButtons() {
    document.getElementById("modeNavigation").classList.add("hidden");
}

function showModeNavigationButtons(currentMode) {
    const navigation = document.getElementById("modeNavigation");
    navigation.querySelectorAll("[data-mode-target]").forEach(button => {
        button.style.display = button.dataset.modeTarget === currentMode ? "none" : "block";
    });
    navigation.classList.remove("hidden");
}

function inputAnswer(value) {
    setAnswerButtonsVisible(false);
    document.getElementById('currentInput').innerText = String(value).includes('.') ? String(value) : String(value);
    checkAnswer(value);
}

function practiceSound(value) {
    const fileId = fileIdFor(value);
    document.getElementById("currentInput").innerText = String(value);
    document.getElementById("statusArea").innerText = `${value}の音を再生します。`;
    playSound(`sound/confirmation_${fileId}.wav`);
}

function checkSound() {
    const status = document.getElementById("statusArea");
    playSound("sound/zunda_check.mp3", (played) => {
        if (status && played) status.innerText = "ヘッドホンの左右の音を確認しました。";
    });
    if (status) status.innerText = "ヘッドホンの左右の音を確認してください。";
}

function playRules() {
    const status = document.getElementById("statusArea");
    playSound("sound/rule.mp3", (played) => {
        if (status && played) status.innerText = "遊び方の説明が終わりました。";
    });
    if (status) status.innerText = "遊び方を再生しています。";
}

function checkSoundPosition() {
    const status = document.getElementById("statusArea");
    playSound("sound/hint_01.mp3", () => {
        if (status) status.innerText = "音の位置を確認しています。";
        playSound("sound/hint.mp3", (played) => {
            if (status && played) status.innerText = "音の位置を確認しました。";
        });
    });
    if (status) status.innerText = "音の位置を確認しています。";
}

function startPractice() {
    gameMode = "practice";
    currentBallPositions = ballPositions;
    setModeTitle("練習モード");
    score = 0;
    practiceCount = 0;
    practiceCorrect = 0;
    setAnswerButtonsVisible(false);
    setPracticeSoundButtonsVisible(true);
    showModeNavigationButtons("practice");
    document.getElementById("endGameButton").style.display = "none";
    document.getElementById("modeSelection").classList.add("hidden");
    document.getElementById("gameArea").classList.remove("hidden");
    document.getElementById("rankingArea").classList.add("hidden");
    document.getElementById("answerModeHint").innerText = "練習したい音を選ぶと、その確認音が流れます。何度でも選べます。";
    document.getElementById("currentInput").innerText = "-";
    document.getElementById("statusArea").innerText = "練習したい音を選んでください。";
    setBackButtonVisible(true);
    playSound("sound/confirmation_start.mp3");
}

function startBeginner() {
    startDifficultyMode("beginner", "初級モード", beginnerBallPositions, "sound/first_mode.mp3");
}

function startIntermediate() {
    startDifficultyMode("intermediate", "中級モード", intermediateBallPositions, "sound/middle_mode.mp3");
}

function startDifficultyMode(mode, title, positions, startSound) {
    gameMode = mode;
    currentBallPositions = positions;
    renderAnswerButtons(positions);
    setModeTitle(title);
    score = 0;
    practiceCount = 0;
    practiceCorrect = 0;
    setAnswerButtonsVisible(false);
    setPracticeSoundButtonsVisible(false);
    showModeNavigationButtons(mode);
    document.getElementById("endGameButton").style.display = "none";
    document.getElementById("modeSelection").classList.add("hidden");
    document.getElementById("gameArea").classList.remove("hidden");
    document.getElementById("rankingArea").classList.add("hidden");
    document.getElementById("answerModeHint").innerText = "音を聞いたら、数字ボタンで回答してください。";
    setBackButtonVisible(true);
    if (startSound) {
        playSound(startSound, () => {
            nextQuestion();
        });
    } else {
        nextQuestion();
    }
}

function startChampionship() {
    gameMode = "championship";
    currentBallPositions = ballPositions;
    renderAnswerButtons(ballPositions);
    setModeTitle("選手権モード");
    score = 0;
    setAnswerButtonsVisible(false);
    setPracticeSoundButtonsVisible(false);
    showModeNavigationButtons("championship");
    document.getElementById("endGameButton").style.display = "block";
    document.getElementById("modeSelection").classList.add("hidden");
    document.getElementById("gameArea").classList.remove("hidden");
    document.getElementById("rankingArea").classList.add("hidden");
    document.getElementById("answerModeHint").innerText = "音を聞いたら、数字ボタンで回答してください。";
    setBackButtonVisible(true);
    playSound("sound/start_pro.mp3", () => {
        nextQuestion();
    });
}

function retryChampionship() {
    stopRankingRealtime();
    const scoreSubmitArea = document.getElementById("scoreSubmitArea");
    const nameInput = document.getElementById("nameInput");
    const submitBtn = document.querySelector('#scoreSubmitArea button[onclick="submitScore()"]');
    if (scoreSubmitArea) scoreSubmitArea.style.display = "none";
    if (nameInput) nameInput.value = "";
    if (submitBtn) submitBtn.disabled = false;
    startChampionship();
}

// ==========================================
// 4. ゲーム進行ロジック
// ==========================================

function nextQuestion() {
    if (isFiveQuestionMode() && practiceCount >= 5) {
        finishFiveQuestionMode();
        return;
    }

    stopAllSounds();

    const randomIndex = Math.floor(Math.random() * currentBallPositions.length);
    currentCorrectAnswer = currentBallPositions[randomIndex];
    
    document.getElementById("statusArea").innerText = "音を聞いて、数字ボタンで回答してください。";
    document.getElementById("currentInput").innerText = "-"; 

    // 1. 試合セット（quiz_X.mp3）を再生
    playSound(`sound/quiz_${fileIdFor(currentCorrectAnswer)}.mp3`, () => {
        // 2. 終わったらランダムに「どこ？」を再生
        const randomDoko = whereSounds[Math.floor(Math.random() * whereSounds.length)];
        playSound(randomDoko, () => {
            setAnswerButtonsVisible(true);
        });
    });
}

function checkAnswer(playerInput) {
    if (parseFloat(playerInput) === currentCorrectAnswer) {
        if (isFiveQuestionMode()) {
            practiceCorrect++;
        } else {
            score++;
        }
        // 正解時のバイブレーション（スマホのみ）
        if (navigator.vibrate) navigator.vibrate([100, 50, 100]);
        
        playSound("sound/seikai.mp3", () => {
            if (isFiveQuestionMode()) practiceCount++;
            setTimeout(nextQuestion, 800);
        });
    } else {
        // 不正解時のバイブレーション（スマホのみ）
        if (navigator.vibrate) navigator.vibrate(500);

        playSound("sound/no.mp3", () => {
            playSound(`sound/answer_${fileIdFor(currentCorrectAnswer)}.mp3`, () => {
                if (isFiveQuestionMode()) {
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
// 5. コア関数・ランキング
// ==========================================

function playSound(file, callback) {
    stopAllSounds();
    const audioEl = getSfxAudioEl();
    const playbackId = audioPlaybackId;
    audioEl.onended = null;
    audioEl.pause();
    audioEl.currentTime = 0;
    audioEl.src = file;
    currentAudio = audioEl;
    audioEl.play().then(() => {
        if (playbackId !== audioPlaybackId || currentAudio !== audioEl) return;
        audioEl.onended = () => {
            if (playbackId !== audioPlaybackId || currentAudio !== audioEl) return;
            if (currentAudio === audioEl) currentAudio = null;
            if (callback) callback(true);
        };
    }).catch(e => {
        if (playbackId !== audioPlaybackId || currentAudio !== audioEl) return;
        console.error("再生エラー:", file, e);
        if (currentAudio === audioEl) currentAudio = null;
        const status = document.getElementById("statusArea");
        if (status) status.innerText = `音声を再生できませんでした: ${file}`;
        if (callback) callback(false);
    });
}

function finishFiveQuestionMode() {
    const status = document.getElementById("statusArea");
    const modeTitle = gameMode === "beginner" ? "初級モード" :
        "中級モード";
    if (status) status.innerText = `${modeTitle}終了！5問中${practiceCorrect}問正解なのだ。`;
    document.getElementById("currentInput").innerText = `${practiceCorrect} / 5`;
    playSound("sound/modechange.mp3", () => {
        if (status) {
            status.innerText = `${modeTitle}終了！5問中${practiceCorrect}問正解なのだ。別のモードを選べます。`;
        }
    });
}

function endGame() {
    setAnswerButtonsVisible(false);
    setBackButtonVisible(false);
    document.getElementById("gameArea").classList.add("hidden");
    document.getElementById("rankingArea").classList.remove("hidden");
    document.getElementById("finalScore").innerText = score;
    const canSubmitScore = gameMode === "championship";
    document.getElementById("retryChampionshipButton").style.display =
        canSubmitScore ? "block" : "none";
    document.getElementById("finalScoreSummary").style.display = canSubmitScore ? "block" : "none";
    document.getElementById("scoreSubmitArea").style.display = canSubmitScore ? "block" : "none";
    const submitBtn = document.querySelector('#scoreSubmitArea button[onclick="submitScore()"]');
    if (submitBtn) submitBtn.disabled = false;
    if (canSubmitScore) {
        loadRanking();
        startRankingRealtime();
    } else {
        stopRankingRealtime();
        const status = document.getElementById("rankingStatus");
        const list = document.getElementById("rankingList");
        if (status) status.innerText = "練習モードのスコアはランキングに登録されません。";
        if (list) list.textContent = "";
    }
}

async function submitScore() {
    const status = document.getElementById("statusArea");
    const submitBtn = document.querySelector('#scoreSubmitArea button[onclick="submitScore()"]');
    if (gameMode !== "championship") {
        if (status) status.innerText = "選手権モードのスコアのみ登録できます。";
        return;
    }
    try {
        const name = document.getElementById("nameInput").value || "ななし";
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
        if (status) status.innerText = `送信に失敗しました: ${err.message || err}`;
        if (submitBtn) submitBtn.disabled = false;
    }
}

// 送信したスコアと、自分が何位だったかを音声で読み上げる
async function announceScoreAndRank() {
    const playbackId = audioPlaybackId;
    try {
        // 自分より高いスコアの人数を数えて、+1すれば順位になる
        const higherSnap = await db.collection("rankings").where("score", ">", score).get();
        const rank = higherSnap.size + 1;

        if (playbackId !== audioPlaybackId) return;
        if (typeof window.speechSynthesis === 'undefined') return;
        const msg = new SpeechSynthesisUtterance(`あなたのスコアは${score}点、順位は${rank}番目です。`);
        msg.lang = 'ja-JP';
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(msg);
    } catch (e) {
        console.warn('順位の読み上げに失敗しました', e);
    }
}

function renderRankingList(snapshot, listEl) {
    if (!listEl) return;

    listEl.textContent = '';
    const title = document.createElement('h3');
    title.style.textAlign = 'center';
    title.textContent = 'TOP 10';
    listEl.appendChild(title);

    let rank = 1;
    snapshot.forEach(doc => {
        const data = doc.data();
        const name = typeof data.name === 'string' && data.name ? data.name : 'ななし';
        const points = (data.score !== undefined && data.score !== null) ? data.score : '-';
        const time = data.timestamp && data.timestamp.toDate ? data.timestamp.toDate().toLocaleString() : '';

        const row = document.createElement('div');
        row.style.cssText = 'padding:8px 6px; border-bottom:1px solid #222; display:flex; justify-content:space-between; align-items:center;';

        const details = document.createElement('div');
        const player = document.createElement('strong');
        player.textContent = `${rank}. ${name}`;
        details.appendChild(player);

        const timestamp = document.createElement('div');
        timestamp.style.fontSize = '0.9rem';
        timestamp.style.color = '#bbb';
        timestamp.textContent = time;
        details.appendChild(timestamp);

        const scoreLabel = document.createElement('div');
        scoreLabel.style.fontSize = '1.2rem';
        scoreLabel.textContent = `${points}点`;

        row.appendChild(details);
        row.appendChild(scoreLabel);
        listEl.appendChild(row);
        rank++;
    });
}

async function loadRanking() {
    const statusEl = document.getElementById('rankingStatus');
    const listEl = document.getElementById('rankingList');
    if (statusEl) statusEl.innerText = 'ランキングを読み込んでいます...';
    if (listEl) listEl.textContent = '';
    try {
        const snapshot = await db.collection("rankings").orderBy("score", "desc").limit(10).get();
        if (!snapshot || snapshot.empty) {
            if (statusEl) statusEl.innerText = 'ランキングはまだ記録がありません。';
            return;
        }
        renderRankingList(snapshot, listEl);
        if (statusEl) statusEl.innerText = `読み込み完了: 上位 ${snapshot.size} 件を表示`; 
    } catch (err) {
        console.error('loadRanking error', err);
        if (statusEl) statusEl.innerText = `ランキングの取得に失敗しました: ${err.message || err}`;
        if (listEl) listEl.textContent = '';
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
                if (listEl) listEl.textContent = '';
                return;
            }
            renderRankingList(snapshot, listEl);
            if (statusEl) statusEl.innerText = `リアルタイム更新: 上位 ${snapshot.size} 件`;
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

// 読み込み完了時にコントロールをセットアップし、Firestore接続を確認
window.addEventListener('load', () => {
    setupGlobalControls();
    testFirestoreConnection();
});

// ==========================================
