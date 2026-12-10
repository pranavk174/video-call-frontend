"use client";

// =============================================================
//  Home Page: yahan user apna naam aur Room ID daalta hai
// =============================================================

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function HomePage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [roomId, setRoomId] = useState("");

  // Random room id banane ke liye
  function createRandomRoom() {
    const id = Math.random().toString(36).substring(2, 8);
    setRoomId(id);
  }

  function joinRoom(e) {
    e.preventDefault(); // form submit hone par page reload na ho

    if (!name.trim() || !roomId.trim()) {
      alert("Naam aur Room ID dono daalo");
      return;
    }

    // Naam ko sessionStorage me save kar lete hain, room page wahan se padh lega
    sessionStorage.setItem("userName", name.trim());

    // Room page par bhej do, jaise: /room/abc123
    router.push(`/room/${roomId.trim()}`);
  }

  return (
    <main className="home">
      <form className="card" onSubmit={joinRoom}>
        <h1>📹 Video Call</h1>
        <p className="subtitle">Ek Room ID daalo aur dost ko bhi wahi ID do</p>

        <label>Aapka naam</label>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="jaise: Pranav"
        />

        <label>Room ID</label>
        <div className="row">
          <input
            value={roomId}
            onChange={(e) => setRoomId(e.target.value)}
            placeholder="jaise: abc123"
          />
          <button type="button" className="btn-secondary" onClick={createRandomRoom}>
            New
          </button>
        </div>

        <button type="submit" className="btn-primary">
          Join Call
        </button>
      </form>
    </main>
  );
}
