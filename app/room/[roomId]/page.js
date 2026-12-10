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
import Image from "next/image";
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
  const [isCreator, setIsCreator] = useState(false); // kya hum hi ne room banaya (host)?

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

    // Server ne bataya ki hum creator (host) hain ya joiner
    socket.on("joined", ({ isCreator }) => {
      setIsCreator(isCreator);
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
  // Baar-baar use hone wali Tailwind classes
  const placeholderClass = `absolute inset-0 flex items-center justify-center p-2.5 text-center bg-slate-800 text-slate-400 ${!isCreator && "opacity-0"}`;
  const nameTagClass =
    "absolute left-2.5 bottom-2.5 rounded-md bg-black/60 px-2.5 py-1 text-[13px]";
  const ctrlClass = "rounded-full px-5 py-3 text-[15px]";
  // Mic/camera band ho toh button orange, warna normal grey
  const toggleClass = (on) =>
    on
      ? `${ctrlClass} bg-slate-700 text-white hover:bg-slate-600`
      : `${ctrlClass} bg-amber-500 text-[#111]`;

  if (error) {
    return (
      <main className="flex min-h-screen items-center justify-center p-5">
        <div className="flex w-full max-w-[400px] flex-col gap-3 rounded-2xl bg-slate-800 p-8 shadow-[0_10px_30px_rgba(0,0,0,0.4)]">
          <h2 className="text-lg leading-normal">⚠️ {error}</h2>
          <button
            className="mt-2 rounded-lg bg-blue-600 p-3 text-base font-semibold text-white hover:bg-blue-700"
            onClick={() => router.push("/")}
          >
            Home par jao
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="flex h-screen flex-col">
      <header className="flex flex-wrap items-center justify-between gap-2 bg-slate-800 px-5 py-3">
        <div>
          Room: <b>{roomId}</b>{" "}
          <button
            className="ml-1.5 rounded-md bg-slate-700 px-2.5 py-1 text-xs text-white"
            onClick={copyRoomId}
          >
            Copy
          </button>{" "}
          {/* Role tag: Host (creator) ya Joiner */}
          <span
            className={`ml-1.5 inline-block rounded-full px-2.5 py-[3px] text-xs ${
              isCreator
                ? "bg-yellow-400 font-semibold text-[#111]"
                : "bg-slate-700 text-slate-300"
            }`}
          >
            {isCreator ? "👑 Host (Creator)" : "Joiner"}
          </span>
        </div>
        {isCreator && <div className="text-sm text-yellow-400">{status}</div>}
      </header>

      <section className="relative flex-1 overflow-hidden p-4">
        {/* Dusre user ka video (bada, poori jagah lega) */}
        <div
          className={`  relative h-full w-full overflow-hidden rounded-xl bg-black`}
        >
          <video
            ref={remoteVideoRef}
            autoPlay
            playsInline
            className={` ${!isCreator && "opacity-0 invisible"}  h-full w-full object-cover`}
          />

          {!isCreator && (
            <div className="size-full absolute inset-0 flex justify-center items-center">
              <Image
                height={300}
                width={300}
                alt="user"
                src="https://images.rawpixel.com/image_png_800/cHJpdmF0ZS9sci9pbWFnZXMvd2Vic2l0ZS8yMDI0LTA5L3Jhd3BpeGVsb2ZmaWNlNV9zaW1wbGVfbWluaW1hbGlzdGljX2JsYWNrX2FuZF93aGl0ZV9pY29uX29mX2FfdV85MTU4MGM0Yi0yZDI3LTRjY2MtYWZhMC1mODFlOTNlNzhhOGUucG5n.png"
              />
            </div>
          )}

          {isCreator && (!remoteConnected || !remoteCamOn) && (
            <div className={placeholderClass}>
              {remoteConnected
                ? `📷 ${remoteName} ne camera band kiya hai`
                : "⏳ Dusre user ka wait kar rahe hain..."}
            </div>
          )}

          {remoteConnected && (
            <div className={nameTagClass}>
              {remoteName} {!remoteMicOn && "🔇"}
            </div>
          )}
        </div>

        {/* Apna video (chhota, neeche right kone me). Mobile par chhota aur lamba */}
        <div
          className={`  ${!isCreator && "opacity-0"} absolute right-6 bottom-6 h-40 w-[120px] overflow-hidden rounded-xl border-2 border-slate-700 bg-black sm:right-7 sm:bottom-7 sm:h-[150px] sm:w-[220px]`}
        >
          {/* muted: apni hi awaaz khud ko sunai na de (echo na ho) */}
          {/* -scale-x-100: apna video mirror jaisa dikhe */}
          <video
            ref={localVideoRef}
            autoPlay
            playsInline
            muted
            className="h-full w-full -scale-x-100 object-cover"
          />
          {!camOn && <div className={placeholderClass}>📷 Camera off</div>}
          <div className={nameTagClass}>You {!micOn && "🔇"}</div>
        </div>
      </section>

      <footer className="flex flex-wrap justify-center gap-3 bg-slate-800 p-4">
        <button className={toggleClass(micOn)} onClick={toggleMic}>
          {micOn ? "🎤 Mute" : "🔇 Unmute"}
        </button>

        {isCreator && (
          <button className={toggleClass(camOn)} onClick={toggleCamera}>
            {camOn ? "📷 Camera Off" : "🚫 Camera On"}
          </button>
        )}

        <button
          className={`${ctrlClass} bg-red-600 text-white hover:bg-red-700`}
          onClick={endCall}
        >
          📞 End Call
        </button>
      </footer>
    </main>
  );
}
