(() => {
  const config = window.LIUQI_RUNTIME_CONFIG || {};
  const sessionKey = "liuqi-public-session-v1";
  const voiceKey = "liuqi-public-voice-v1";
  const apiBase = String(config.apiBaseUrl || "").trim().replace(/\/+$/, "");
  const reconnectDelayMs = Number(config.reconnectDelayMs || 15_000);
  const gameStatePollMs = Math.max(750, Number(config.gameStatePollMs || 2_000));
  const semanticMotions = new Set([
    "idle",
    "smirk",
    "nod",
    "shake_head",
    "lean_forward",
    "thinking",
    "encourage",
    "tilt_head",
    "recoil",
    "laugh",
    "sigh",
    "celebrate",
  ]);
  const motionDurations = {
    smirk: 2_600,
    nod: 1_350,
    shake_head: 1_350,
    lean_forward: 2_500,
    thinking: 2_800,
    encourage: 2_250,
    tilt_head: 2_400,
    recoil: 1_550,
    laugh: 2_100,
    sigh: 2_400,
    celebrate: 2_200,
  };
  const emotionMotions = {
    teasing: "smirk",
    happy: "nod",
    serious: "lean_forward",
    thinking: "thinking",
    concerned: "encourage",
    surprised: "recoil",
  };
  const contentMotionRules = [
    { pattern: /恭喜|做到了|完成了|成功了|太好了|太厲害/, action: "celebrate" },
    { pattern: /哈哈|笑死|好好笑|太好笑/, action: "laugh" },
    { pattern: /居然|真的假的|不敢相信|沒想到/, action: "recoil" },
    { pattern: /別怕|沒事的|慢慢來|加油|先休息/, action: "encourage" },
    { pattern: /我不同意|不行|不要這樣|才不是/, action: "shake_head" },
  ];
  const gameMotionAliases = {
    game_turn_left: "tilt_head",
    game_turn_right: "tilt_head",
    game_look_up: "tilt_head",
    game_look_down: "thinking",
    game_move: "lean_forward",
    game_retreat: "recoil",
    game_jump: "celebrate",
    game_mine: "nod",
    game_place: "nod",
    game_use: "smirk",
    osu_hit: "nod",
    osu_miss: "recoil",
    osu_combo: "celebrate",
    osu_slider: "lean_forward",
    osu_spinner: "thinking",
  };

  const state = {
    sessionId: getOrCreateSessionId(),
    online: false,
    busy: false,
    voice: localStorage.getItem(voiceKey) === "on",
    stream: null,
    camera: false,
    recognition: null,
    avatarStreaming: false,
    avatarRetryTimer: null,
    presenceTimer: null,
    motionTimer: null,
    reconnectTimer: null,
    gamePollTimer: null,
    lastGameRevision: "",
  };

  const $ = (id) => document.getElementById(id);
  const messages = $("messages");
  const input = $("messageInput");

  function getOrCreateSessionId() {
    const existing = localStorage.getItem(sessionKey);
    if (/^[A-Za-z0-9_-]{20,96}$/.test(existing || "")) {
      return existing;
    }
    const generated = globalThis.crypto?.randomUUID
      ? globalThis.crypto.randomUUID()
      : `web_${Date.now()}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(sessionKey, generated);
    return generated;
  }

  function endpoint(path) {
    return apiBase ? `${apiBase}${path}` : "";
  }

  function setControlsEnabled(enabled) {
    input.disabled = !enabled || state.busy;
    $("sendButton").disabled = !enabled || state.busy;
    $("micButton").disabled = !enabled || state.busy;
    $("cameraButton").disabled = !enabled || state.busy;
    $("voiceButton").disabled = !enabled || state.busy;
    document.querySelectorAll("#quickPrompts button").forEach((button) => {
      button.disabled = !enabled || state.busy;
    });
    input.placeholder = enabled ? "跟琉祈說些什麼…" : "琉祈離線中…";
  }

  function setOnline(online, detail = "") {
    const wasOnline = state.online;
    state.online = online;
    $("connectionDot").classList.toggle("online", online);
    $("connectionDot").classList.toggle("offline", !online);
    $("connectionText").textContent = online ? "琉祈在線" : detail || "琉祈離線";
    $("presenceState").textContent = online ? "ONLINE" : "OFFLINE";
    $("presenceState").classList.toggle("online", online);
    $("offlineNotice").hidden = online;
    if (online) {
      $("presenceLine").textContent = "我在。別先問我會什麼，直接丟一句過來比較快。";
      if (!wasOnline) {
        setActivity("idle");
        playSemanticMotion("idle", "neutral");
      }
    } else {
      clearTimeout(state.gamePollTimer);
      $("presenceLine").textContent = "等 Runtime 上線後，我們再真的聊。假裝有回覆這種事很省算力，但也很沒靈魂。";
      setActivity("offline");
      playSemanticMotion("idle", "neutral");
    }
    setControlsEnabled(online);
  }

  function setActivity(activity, durationMs = 0) {
    clearTimeout(state.presenceTimer);
    const labels = {
      offline: "離線",
      idle: "待機中",
      listening: "正在聽",
      thinking: "思考中",
      speaking: "回話中",
      playing: "遊戲中",
    };
    const clean = Object.hasOwn(labels, activity) ? activity : "idle";
    $("presenceVisual").dataset.activity = clean;
    $("activityState").textContent = labels[clean];
    if (durationMs > 0) {
      state.presenceTimer = setTimeout(() => {
        if (state.online && !state.busy) {
          setActivity("idle");
        }
      }, durationMs);
    }
  }

  function resolveSemanticMotion(action, emotion, text) {
    if (semanticMotions.has(action) && action !== "idle") {
      return action;
    }
    const contentRule = contentMotionRules.find((rule) => rule.pattern.test(text || ""));
    if (contentRule) {
      return contentRule.action;
    }
    return emotionMotions[emotion] || "idle";
  }

  function playSemanticMotion(action, emotion = "neutral", text = "") {
    clearTimeout(state.motionTimer);
    const visual = $("presenceVisual");
    const layer = $("avatarMotionLayer");
    const cleanAction = resolveSemanticMotion(action, emotion, text);
    visual.dataset.emotion = emotion || "neutral";
    visual.dataset.action = cleanAction;
    visual.dataset.motion = "idle";
    void layer.offsetWidth;
    visual.dataset.motion = cleanAction;

    const duration = motionDurations[cleanAction] || 0;
    if (duration > 0 && cleanAction !== "thinking") {
      state.motionTimer = setTimeout(() => {
        if (visual.dataset.motion === cleanAction) {
          visual.dataset.motion = "idle";
        }
      }, duration + 80);
    }
  }

  function updateGamePresence(gameState) {
    const line = $("gameStateLine");
    const active = gameState?.active || null;
    if (!active?.live) {
      line.hidden = true;
      line.textContent = "";
      if (state.lastGameRevision && !state.busy && state.online) {
        setActivity("idle");
      }
      state.lastGameRevision = "";
      return;
    }

    line.textContent = active.summary || `${active.game} 正在進行中`;
    line.hidden = false;
    const revision = `${active.game}|${active.updated_at}|${active.action}`;
    if (revision === state.lastGameRevision || state.busy) {
      return;
    }
    state.lastGameRevision = revision;
    const motion = active.motion || gameMotionAliases[active.action] || "thinking";
    playSemanticMotion(motion, active.emotion || "thinking", active.summary || "");
    setActivity("playing", 4_000);
  }

  function addMessage(who, text, kind = "liuqi") {
    const article = document.createElement("article");
    article.className = `message ${kind}`;
    const name = document.createElement("span");
    name.className = "message-name";
    name.textContent = who;
    const body = document.createElement("div");
    body.className = "message-body";
    const paragraph = document.createElement("p");
    paragraph.textContent = text;
    body.append(paragraph);
    article.append(name, body);
    messages.append(article);
    messages.scrollTop = messages.scrollHeight;
    return article;
  }

  function addGreeting() {
    addMessage(
      "琉祈",
      "嗨，我是琉祈。先講好，我會吐槽，但不會真的踩你。今天想聊什麼？",
    );
  }

  function addTyping() {
    const article = document.createElement("article");
    article.className = "message typing";
    article.id = "typingMessage";
    const name = document.createElement("span");
    name.className = "message-name";
    name.textContent = "琉祈";
    const body = document.createElement("div");
    body.className = "message-body";
    for (let index = 0; index < 3; index += 1) {
      const dot = document.createElement("span");
      dot.className = "typing-dot";
      body.append(dot);
    }
    article.append(name, body);
    messages.append(article);
    messages.scrollTop = messages.scrollHeight;
  }

  function removeTyping() {
    $("typingMessage")?.remove();
  }

  function setBusy(busy) {
    state.busy = busy;
    $("presenceVisual").classList.toggle("thinking", busy);
    $("sendButton").textContent = busy ? "思考中" : "送出";
    if (busy) {
      setActivity("thinking");
      playSemanticMotion("thinking", "thinking");
    }
    setControlsEnabled(state.online);
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 7_000) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal, cache: "no-store" });
    } finally {
      clearTimeout(timeout);
    }
  }

  async function refreshRuntime() {
    clearTimeout(state.reconnectTimer);
    if (!apiBase) {
      setOnline(false, "尚未設定 Runtime");
      return;
    }
    try {
      const response = await fetchWithTimeout(endpoint("/api/status"));
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const status = await response.json();
      if (status.public_mode !== true) {
        throw new Error("Runtime 尚未切到公開訪客模式");
      }
      setOnline(true);
      updateGamePresence(status.game_state);
      scheduleGameStatePoll(0);
      if (status.avatar_bridge_enabled) {
        startAvatarStream();
      } else {
        stopAvatarStream();
      }
    } catch (error) {
      const detail = error?.name === "AbortError" ? "連線逾時" : "琉祈離線";
      setOnline(false, detail);
      updateGamePresence(null);
      stopAvatarStream();
    } finally {
      state.reconnectTimer = setTimeout(refreshRuntime, reconnectDelayMs);
    }
  }

  function scheduleGameStatePoll(delay = gameStatePollMs) {
    clearTimeout(state.gamePollTimer);
    if (state.online) {
      state.gamePollTimer = setTimeout(refreshGameState, delay);
    }
  }

  async function refreshGameState() {
    if (!state.online || !apiBase) {
      return;
    }
    try {
      const response = await fetchWithTimeout(endpoint("/api/game-state"), {}, 4_000);
      if (response.ok) {
        updateGamePresence(await response.json());
      }
    } catch (_) {
      // Game telemetry is optional. Chat stays online when a game loop is absent.
    } finally {
      scheduleGameStatePoll();
    }
  }

  async function sendMessage(messageOverride = "") {
    const message = String(messageOverride || input.value).trim();
    if (!message || state.busy) {
      return;
    }
    if (!state.online) {
      await refreshRuntime();
      if (!state.online) {
        return;
      }
    }

    addMessage("你", message, "you");
    input.value = "";
    $("quickPrompts").hidden = true;
    setBusy(true);
    addTyping();

    try {
      const response = await fetchWithTimeout(
        endpoint("/api/chat"),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            session_id: state.sessionId,
            message,
            speak: state.voice,
            image_data_url: cameraFrame(),
          }),
        },
        45_000,
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || `Runtime 回傳 HTTP ${response.status}`);
      }
      removeTyping();
      const replyText = data.text || "我剛剛沒把話說出來，再問一次。";
      addMessage("琉祈", replyText);
      playSemanticMotion(data.action || "idle", data.emotion || "neutral", replyText);
      const performanceMs = Math.max(1_400, Math.min(9_000, 900 + replyText.length * 85));
      setActivity("speaking", performanceMs);
      if (state.voice && data.audio_url) {
        playRuntimeAudio(data.audio_url).catch(() => {
          addMessage("系統", "瀏覽器擋住語音播放，點一下「語音關閉」再重新開啟即可。", "system");
        });
      }
    } catch (error) {
      removeTyping();
      playSemanticMotion("sigh", "concerned");
      const messageText = error?.name === "AbortError"
        ? "這輪等太久了，我先停下來。再送一次，別讓網路替我裝沉默。"
        : `這輪沒有接成功：${error.message || "Runtime 無回應"}`;
      addMessage("系統", messageText, "system");
      await refreshRuntime();
    } finally {
      setBusy(false);
      if (state.online) {
        input.focus();
      }
    }
  }

  async function playRuntimeAudio(path) {
    const response = await fetch(new URL(path, `${apiBase}/`).toString(), { cache: "no-store" });
    if (!response.ok) {
      throw new Error("語音檔讀取失敗");
    }
    const objectUrl = URL.createObjectURL(await response.blob());
    const audio = new Audio(objectUrl);
    audio.addEventListener("ended", () => URL.revokeObjectURL(objectUrl), { once: true });
    audio.addEventListener("play", () => setActivity("speaking"), { once: true });
    audio.addEventListener("ended", () => setActivity("idle"), { once: true });
    await audio.play();
  }

  function updateVoiceButton() {
    $("voiceButton").textContent = state.voice ? "語音開啟" : "語音關閉";
    $("voiceButton").classList.toggle("active", state.voice);
    $("voiceButton").setAttribute("aria-pressed", String(state.voice));
  }

  async function startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      addMessage("系統", "這個瀏覽器不支援鏡頭輸入。", "system");
      return;
    }
    try {
      state.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 720 } },
        audio: false,
      });
      $("cameraPreview").srcObject = state.stream;
      await $("cameraPreview").play();
      state.camera = true;
      $("cameraButton").classList.add("active");
      $("cameraRow").hidden = false;
    } catch (error) {
      addMessage("系統", `鏡頭沒有開起來：${error.message || "請檢查瀏覽器權限"}`, "system");
    }
  }

  function stopCamera() {
    state.stream?.getTracks().forEach((track) => track.stop());
    state.stream = null;
    state.camera = false;
    $("cameraButton").classList.remove("active");
    $("cameraRow").hidden = true;
  }

  function cameraFrame() {
    const video = $("cameraPreview");
    if (!state.camera || !video.videoWidth) {
      return null;
    }
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = Math.round(640 * video.videoHeight / video.videoWidth);
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.82);
  }

  function setupRecognition() {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      return;
    }
    const recognition = new Recognition();
    recognition.lang = "zh-TW";
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.onstart = () => {
      $("micButton").classList.add("active");
      $("micButton").textContent = "正在聽";
      setActivity("listening");
    };
    recognition.onend = () => {
      $("micButton").classList.remove("active");
      $("micButton").textContent = "麥克風";
      if (!state.busy && state.online) {
        setActivity("idle");
      }
    };
    recognition.onerror = () => {
      addMessage("系統", "語音辨識沒有成功，可以直接打字。", "system");
    };
    recognition.onresult = (event) => {
      input.value = Array.from(event.results)
        .map((result) => result[0].transcript)
        .join("");
    };
    state.recognition = recognition;
  }

  function startAvatarStream() {
    if (state.avatarStreaming || !apiBase) {
      return;
    }
    clearTimeout(state.avatarRetryTimer);
    const image = $("avatarFrame");
    state.avatarStreaming = true;
    $("presenceVisual").dataset.avatar = "connecting";
    image.onload = () => {
      $("presenceVisual").dataset.avatar = "live";
      $("avatarPlaceholder").hidden = true;
    };
    image.onerror = () => {
      state.avatarStreaming = false;
      image.removeAttribute("src");
      $("presenceVisual").dataset.avatar = "standby";
      $("avatarPlaceholder").hidden = false;
      state.avatarRetryTimer = setTimeout(startAvatarStream, 4_000);
    };
    image.src = endpoint(`/api/avatar-stream?t=${Date.now()}`);
  }

  function stopAvatarStream() {
    clearTimeout(state.avatarRetryTimer);
    state.avatarRetryTimer = null;
    state.avatarStreaming = false;
    const image = $("avatarFrame");
    image.onload = null;
    image.onerror = null;
    image.removeAttribute("src");
    $("presenceVisual").dataset.avatar = "standby";
    $("avatarPlaceholder").hidden = false;
  }

  function resetConversation() {
    stopCamera();
    state.sessionId = globalThis.crypto?.randomUUID
      ? globalThis.crypto.randomUUID()
      : `web_${Date.now()}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(sessionKey, state.sessionId);
    messages.replaceChildren();
    $("quickPrompts").hidden = false;
    $("presenceVisual").dataset.emotion = "neutral";
    $("presenceVisual").dataset.action = "idle";
    playSemanticMotion("idle", "neutral");
    setActivity(state.online ? "idle" : "offline");
    addGreeting();
    input.focus();
  }

  $("chatForm").addEventListener("submit", (event) => {
    event.preventDefault();
    sendMessage();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  });
  document.querySelectorAll("#quickPrompts button").forEach((button) => {
    button.addEventListener("click", () => sendMessage(button.dataset.prompt || ""));
  });
  $("micButton").addEventListener("click", () => {
    if (!state.recognition) {
      setupRecognition();
    }
    if (state.recognition) {
      state.recognition.start();
    } else {
      addMessage("系統", "這個瀏覽器沒有內建中文語音辨識，可以直接打字。", "system");
    }
  });
  $("cameraButton").addEventListener("click", () => {
    if (state.camera) {
      stopCamera();
    } else {
      startCamera();
    }
  });
  $("voiceButton").addEventListener("click", () => {
    state.voice = !state.voice;
    localStorage.setItem(voiceKey, state.voice ? "on" : "off");
    updateVoiceButton();
  });
  $("newChatButton").addEventListener("click", () => $("confirmDialog").showModal());
  $("confirmNewChatButton").addEventListener("click", resetConversation);
  window.addEventListener("beforeunload", () => {
    clearTimeout(state.gamePollTimer);
    stopCamera();
    stopAvatarStream();
  });

  addGreeting();
  updateVoiceButton();
  setOnline(false, "正在找琉祈");
  refreshRuntime();
})();
