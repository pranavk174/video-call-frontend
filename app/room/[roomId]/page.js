"use client";

// =============================================================
//  Room Page: yahan actual video call hoti hai
// =============================================================
//  Flow (simple bhasha me):
//  1. Camera + mic ki permission lo (getUserMedia)
//  2. Socket.io se backend (signaling server) se connect ho
//  3. Room join karo
//  4. Jab dusra user aata hai:
//       - Pehle wala user "offer" bhejta hai
//       - Naya user "answer" bhejta hai
//       - Dono ICE candidates (network ke raaste) share karte hain
//  5. WebRTC dono browsers ko direct connect kar deta hai, aur video chalne lagta hai
//
//  Reconnect:
//   - Internet thodi der gaya  -> WebRTC ka "ICE restart" connection wapas jodta hai
//   - Socket (server) se connection toota -> Socket.io khud reconnect karta hai,
//     hum dobara room join karte hain aur call nayi ban jaati hai
// =============================================================

import { useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { io } from "socket.io-client";

// Backend ka URL. Agar .env.local me nahi diya, toh usi website se connect karenge
// jisse page khula hai (Next.js use backend tak proxy kar dega, next.config.mjs dekho).
const SOCKET_URL = process.env.NEXT_PUBLIC_SOCKET_URL || "";

// STUN server: yeh browser ko apna public IP pata karne me madad karta hai
const ICE_CONFIG = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ],
};

// TURN server: jab dono device ALAG network par hon (jaise Jio vs Airtel, ya mobile data vs WiFi)
// aur direct connect na ho paaye, tab video TURN server ke through jaata hai.
// .env.local me set karo. Ek se zyada URL comma (,) laga ke de sakte ho.
console.log(process.env.NEXT_PUBLIC_TURN_URL, "urlllllssss");
const TURN_URLS = (process.env.NEXT_PUBLIC_TURN_URL || "")
  .split(",")
  .map((url) => url.trim())
  .filter((url) => url !== "");

const HAS_TURN = TURN_URLS.length > 0;

if (HAS_TURN) {
  ICE_CONFIG.iceServers.push({
    urls: TURN_URLS,
    username: process.env.NEXT_PUBLIC_TURN_USERNAME,
    credential: process.env.NEXT_PUBLIC_TURN_PASSWORD,
  });
}

// Har browser tab ka ek fixed userId (reconnect par server isse pehchaanta hai)
function getUserId() {
  let id = sessionStorage.getItem("userId");
  if (!id) {
    id = Math.random().toString(36).substring(2, 12);
    sessionStorage.setItem("userId", id);
  }
  return id;
}

export default function RoomPage() {
  const { roomId } = useParams(); // URL se room id, jaise /room/abc123 -> "abc123"
  const router = useRouter();

  // ---------- Video elements ----------
  const localVideoRef = useRef(null); // apna video
  const remoteVideoRef = useRef(null); // dusre user ka video

  // ---------- Refs (inke change hone par page re-render nahi hota) ----------
  const socketRef = useRef(null); // socket.io connection
  const peerRef = useRef(null); // RTCPeerConnection (WebRTC connection)
  const localStreamRef = useRef(null); // apna camera + mic stream
  const remoteSocketIdRef = useRef(null); // dusre user ka socket id
  const isCallerRef = useRef(false); // kya humne call (offer) start ki thi?
  const reconnectTimerRef = useRef(null);
  const endedRef = useRef(false); // kya user ne call end kar di?
  const queueRef = useRef(Promise.resolve()); // signaling messages ko line se chalane ke liye

  // ---------- State (inke change hone par screen update hoti hai) ----------
  const [status, setStatus] = useState("Camera start ho raha hai...");
  const [error, setError] = useState("");
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [remoteConnected, setRemoteConnected] = useState(false);
  const [remoteName, setRemoteName] = useState("");
  const [remoteMicOn, setRemoteMicOn] = useState(true);
  const [remoteCamOn, setRemoteCamOn] = useState(true);

  // Page khulte hi call start karo, page band hone par sab saaf karo
  useEffect(() => {
    start();
    return () => cleanup();
  }, []);

  // =============================================================
  //  STEP 1: Camera + Mic start karo
  // =============================================================
  async function start() {
    let stream;
    try {
      // Pehle camera + mic dono maango
      stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
      });
    } catch (err) {
      console.warn("Camera nahi mila, sirf mic try kar rahe hain:", err);
      try {
        // Camera nahi mila (ya koi aur app use kar raha hai) -> sirf audio se call karo
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (err2) {
        console.error(err2);
        setError(
          "Camera/Mic nahi mila ya permission nahi mili. Browser me allow karo aur page refresh karo.",
        );
        return;
      }
    }

    // Agar is beech user page chhod chuka hai toh camera band karke ruk jao
    if (endedRef.current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }

    localStreamRef.current = stream;
    localVideoRef.current.srcObject = stream;

    // Agar video track hai hi nahi toh camera "off" dikhao
    setCamOn(stream.getVideoTracks().length > 0);
    setMicOn(stream.getAudioTracks().length > 0);

    connectSocket();
  }

  // =============================================================
  //  STEP 2: Signaling server se connect karo
  // =============================================================
  function connectSocket() {
    const socket = io(SOCKET_URL || window.location.origin, {
      // Seedha WebSocket use karo. Dev tunnel / proxy ke saath yahi sabse
      // achha chalta hai (HTTP polling wahan atak jaata hai).
      transports: ["websocket"],
      reconnection: true, // connection toote toh khud dobara try kare
      reconnectionAttempts: Infinity, // jab tak connect na ho, try karta rahe
      reconnectionDelay: 1000, // 1 second baad try
    });
    socketRef.current = socket;

    // "connect" pehli baar bhi chalta hai aur har reconnect par bhi
    socket.on("connect", () => {
      // Agar purani call bachi hai toh band karo, nayi fresh call banegi
      closePeer();

      socket.emit("join-room", {
        roomId,
        userId: getUserId(),
        name: sessionStorage.getItem("userName") || "Guest",
      });
      setStatus("Dusre user ka wait kar rahe hain...");
    });

    socket.on("disconnect", (reason) => {
      if (endedRef.current) return;
      if (reason === "io server disconnect") {
        setStatus("Server ne connection band kar diya");
      } else {
        setStatus("Server se connection toota... reconnect ho raha hai 🔄");
      }
    });

    socket.on("connect_error", (e) => {
      console.log(e, "errorrrrrrrr");
      setStatus(
        "Server se connect nahi ho pa raha... dobara try kar rahe hain 🔄",
      );
    });

    socket.on("room-full", () => {
      setError("Yeh room full hai (ek room me sirf 2 log).");
      cleanup();
    });

    // Neeche wale events ko runInOrder me chalate hain taaki ek message
    // pura process hone ke baad hi agla shuru ho (order bigde nahi)

    // Naya user room me aaya -> hum use call karenge
    socket.on("user-joined", ({ socketId, name }) => {
      runInOrder(async () => {
        setRemoteName(name);
        await callUser(socketId);
      });
    });

    socket.on("offer", (data) => runInOrder(() => handleOffer(data)));
    socket.on("answer", (data) => runInOrder(() => handleAnswer(data)));
    socket.on("ice-candidate", (data) =>
      runInOrder(() => handleIceCandidate(data)),
    );

    socket.on("user-left", ({ socketId }) => {
      runInOrder(() => {
        // Sirf tab band karo jab wahi user gaya jisse hum baat kar rahe the
        if (socketId !== remoteSocketIdRef.current) return;
        closePeer();
        setStatus("Dusra user chala gaya. Wait kar rahe hain...");
      });
    });

    // Dusre user ne mute/unmute ya camera on/off kiya
    socket.on("media-state", ({ micOn, camOn }) => {
      setRemoteMicOn(micOn);
      setRemoteCamOn(camOn);
    });
  }

  // Tasks ko ek line (queue) me chalata hai, ek ke baad ek
  function runInOrder(task) {
    queueRef.current = queueRef.current
      .then(task)
      .catch((err) => console.error("Signaling error:", err));
  }

  // =============================================================
  //  STEP 3: WebRTC Peer Connection banao
  // =============================================================
  function createPeer(remoteId) {
    closePeer(); // agar purana connection hai toh pehle band karo

    remoteSocketIdRef.current = remoteId;
    const peer = new RTCPeerConnection(ICE_CONFIG);
    peerRef.current = peer;

    // Apna camera + mic ka track connection me daalo (taaki dusre ko dikhe/sunai de)
    const stream = localStreamRef.current;
    stream.getTracks().forEach((track) => {
      peer.addTrack(track, stream);
    });

    // Agar hamare paas camera/mic nahi hai, tab bhi dusre ka video/audio
    // RECEIVE karna hai. "recvonly" = sirf lena, bhejna nahi.
    if (stream.getVideoTracks().length === 0) {
      peer.addTransceiver("video", { direction: "recvonly" });
    }
    if (stream.getAudioTracks().length === 0) {
      peer.addTransceiver("audio", { direction: "recvonly" });
    }

    // Dusre user ka video/audio aaya -> remote video me laga do
    peer.ontrack = (event) => {
      remoteVideoRef.current.srcObject = event.streams[0];
    };

    // Naya ICE candidate (network ka raasta) mila -> server ke through dusre ko bhejo
    peer.onicecandidate = (event) => {
      if (event.candidate) {
        socketRef.current.emit("ice-candidate", {
          to: remoteId,
          candidate: event.candidate,
        });
      }
    };

    // Connection ki state badli (connected / disconnected / failed)
    peer.onconnectionstatechange = () => {
      if (peer !== peerRef.current) return; // purane connection ko ignore karo
      handleConnectionState(peer.connectionState);
    };

    return peer;
  }

  // =============================================================
  //  STEP 4a: Call karna (offer bhejna) - room me pehle se baitha user karta hai
  // =============================================================
  async function callUser(remoteId) {
    isCallerRef.current = true;
    const peer = createPeer(remoteId);
    setStatus("Call connect ho rahi hai... 📞");

    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    socketRef.current.emit("offer", { to: remoteId, offer });
  }

  // =============================================================
  //  STEP 4b: Offer mila -> answer bhejna
  // =============================================================
  async function handleOffer({ from, name, offer, iceRestart }) {
    let peer = peerRef.current;

    // ICE restart wala offer hai toh purana connection hi use karo,
    // warna nayi call hai, naya connection banao
    const isRestart = iceRestart && peer && remoteSocketIdRef.current === from;
    if (!isRestart) {
      isCallerRef.current = false;
      peer = createPeer(from);
      setRemoteName(name);
      setStatus("Call connect ho rahi hai... 📞");
    }

    await peer.setRemoteDescription(offer);
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    socketRef.current.emit("answer", { to: from, answer });
  }

  // =============================================================
  //  STEP 4c: Answer mila -> connection set karo
  // =============================================================
  async function handleAnswer({ from, answer }) {
    const peer = peerRef.current;
    if (!peer || from !== remoteSocketIdRef.current) return;
    await peer.setRemoteDescription(answer);
  }

  // =============================================================
  //  STEP 4d: ICE candidate mila -> connection me add karo
  // =============================================================
  async function handleIceCandidate({ from, candidate }) {
    const peer = peerRef.current;
    if (!peer || from !== remoteSocketIdRef.current) return;
    try {
      await peer.addIceCandidate(candidate);
    } catch (err) {
      console.warn("ICE candidate add nahi hua:", err);
    }
  }

  // =============================================================
  //  STEP 5: Connection state handle karo + RECONNECT
  // =============================================================
  function handleConnectionState(state) {
    console.log("Connection state:", state);

    if (state === "connected") {
      clearTimeout(reconnectTimerRef.current);
      setRemoteConnected(true);
      setStatus("Connected ✅");
      sendMediaState(); // dusre ko batao ki hum mute hain ya nahi
      showConnectionType(); // video direct ja raha hai ya TURN se, yeh dikhao
    } else if (state === "disconnected") {
      // Internet thoda weak hua. 3 second wait karo, shayad khud theek ho jaye
      setStatus("Connection weak hai... reconnect kar rahe hain 🔄");
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = setTimeout(() => {
        const peer = peerRef.current;
        if (peer && peer.connectionState !== "connected") {
          restartIce();
        }
      }, 3000);
    } else if (state === "failed") {
      if (HAS_TURN) {
        setStatus("Connection fail hua... dobara jod rahe hain 🔄");
      } else {
        // Bina TURN ke alag-alag network wale users aksar connect nahi ho paate
        setStatus(
          "Connection fail hua ❌ Alag network ke liye TURN server chahiye (.env.local)",
        );
      }
      restartIce();
    }
  }

  // Check karo ki video kis raaste se ja raha hai:
  //   "host" / "srflx" = seedha dusre device tak (direct, peer-to-peer)
  //   "relay"          = TURN server ke through
  async function showConnectionType() {
    const peer = peerRef.current;
    if (!peer) return;

    const stats = await peer.getStats();
    let selectedPair = null;

    // Stats me se woh "candidate-pair" dhoondo jo abhi use ho raha hai
    stats.forEach((report) => {
      if (report.type === "transport" && report.selectedCandidatePairId) {
        selectedPair = stats.get(report.selectedCandidatePairId);
      }
    });
    if (!selectedPair) return;

    const local = stats.get(selectedPair.localCandidateId);
    const remote = stats.get(selectedPair.remoteCandidateId);
    const viaTurn =
      local?.candidateType === "relay" || remote?.candidateType === "relay";

    console.log(
      "Connection type:",
      local?.candidateType,
      "->",
      remote?.candidateType,
    );
    if (peer === peerRef.current && peer.connectionState === "connected") {
      setStatus(
        viaTurn ? "Connected ✅ (TURN server se)" : "Connected ✅ (direct)",
      );
    }
  }

  // ICE restart = naye network raaste dhoondh kar connection dobara jodna
  async function restartIce() {
    const peer = peerRef.current;
    const socket = socketRef.current;

    // Socket hi band hai toh yahan kuch mat karo,
    // socket reconnect hone par room dobara join hoga aur nayi call banegi
    if (!peer || !socket || !socket.connected) return;

    // Sirf caller restart karega. Dono ek saath karenge toh clash hoga.
    if (!isCallerRef.current) return;

    try {
      console.log("ICE restart kar rahe hain...");
      const offer = await peer.createOffer({ iceRestart: true });
      await peer.setLocalDescription(offer);
      socket.emit("offer", {
        to: remoteSocketIdRef.current,
        offer,
        iceRestart: true,
      });
    } catch (err) {
      console.error("ICE restart fail:", err);
    }
  }

  // =============================================================
  //  Controls: Mute / Unmute, Camera On / Off, End Call
  // =============================================================
  function toggleMic() {
    const audioTrack = localStreamRef.current?.getAudioTracks()[0];
    if (!audioTrack) return;
    // enabled = false karne se awaaz jaana band ho jaati hai (mute)
    audioTrack.enabled = !audioTrack.enabled;
    setMicOn(audioTrack.enabled);
    sendMediaState();
  }

  function toggleCamera() {
    const videoTrack = localStreamRef.current?.getVideoTracks()[0];
    if (!videoTrack) return;
    // enabled = false karne se video black ho jaata hai
    videoTrack.enabled = !videoTrack.enabled;
    setCamOn(videoTrack.enabled);
    sendMediaState();
  }

  // Apni mic/camera ki state dusre user ko bhejo
  function sendMediaState() {
    const stream = localStreamRef.current;
    if (!stream || !socketRef.current) return;
    socketRef.current.emit("media-state", {
      micOn: stream.getAudioTracks()[0]?.enabled ?? false,
      camOn: stream.getVideoTracks()[0]?.enabled ?? false,
    });
  }

  function endCall() {
    cleanup();
    router.push("/");
  }

  function copyRoomId() {
    navigator.clipboard?.writeText(roomId);
    alert("Room ID copy ho gayi: " + roomId);
  }

  // =============================================================
  //  Cleanup functions
  // =============================================================

  // Sirf WebRTC connection band karo (socket aur camera chalte rahenge)
  function closePeer() {
    clearTimeout(reconnectTimerRef.current);

    if (peerRef.current) {
      peerRef.current.close();
      peerRef.current = null;
    }
    remoteSocketIdRef.current = null;

    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    setRemoteConnected(false);
    setRemoteMicOn(true);
    setRemoteCamOn(true);
  }

  // Sab kuch band karo: call, socket, camera
  function cleanup() {
    endedRef.current = true;
    closePeer();

    if (socketRef.current) {
      socketRef.current.disconnect();
      socketRef.current = null;
    }

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => track.stop());
      localStreamRef.current = null;
    }
  }

  // =============================================================
  //  UI
  // =============================================================
  if (error) {
    return (
      <main className="home">
        <div className="card">
          <h2>⚠️ {error}</h2>
          <button className="btn-primary" onClick={() => router.push("/")}>
            Home par jao
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="room">
      <header className="topbar">
        <div>
          Room: <b>{roomId}</b>{" "}
          <button className="btn-small" onClick={copyRoomId}>
            Copy
          </button>
        </div>
        <div className="status">{status}</div>
      </header>

      <section className="videos">
        {/* Dusre user ka video (bada) */}
        <div className="video-box remote">
          <video ref={remoteVideoRef} autoPlay playsInline />

          {(!remoteConnected || !remoteCamOn) && (
            <div className="placeholder">
              {remoteConnected
                ? `📷 ${remoteName} ne camera band kiya hai`
                : "⏳ Dusre user ka wait kar rahe hain..."}
            </div>
          )}

          {remoteConnected && (
            <div className="name-tag">
              {remoteName} {!remoteMicOn && "🔇"}
            </div>
          )}
        </div>

        {/* Apna video (chhota, kone me) */}
        <div className="video-box local">
          {/* muted: apni hi awaaz khud ko sunai na de (echo na ho) */}
          <video ref={localVideoRef} autoPlay playsInline muted />
          {!camOn && <div className="placeholder">📷 Camera off</div>}
          <div className="name-tag">You {!micOn && "🔇"}</div>
        </div>
      </section>

      <footer className="controls">
        <button className={micOn ? "ctrl" : "ctrl off"} onClick={toggleMic}>
          {micOn ? "🎤 Mute" : "🔇 Unmute"}
        </button>

        <button className={camOn ? "ctrl" : "ctrl off"} onClick={toggleCamera}>
          {camOn ? "📷 Camera Off" : "🚫 Camera On"}
        </button>

        <button className="ctrl end" onClick={endCall}>
          📞 End Call
        </button>
      </footer>
    </main>
  );
}
