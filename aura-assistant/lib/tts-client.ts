let current: HTMLAudioElement | null = null;
let seq = 0;
let serverOff = false; 

function browserSpeak(text: string) {
  try {
    const synth = window.speechSynthesis;
    if (!synth || !text) return;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text.replace(/[·→()]/g, " "));
    u.lang = "ko-KR";
    let saved = "";
    try { saved = localStorage.getItem("aura-voice") ?? ""; } catch {  }
    const voices = synth.getVoices();
    const v = voices.find((x) => x.name === saved) ?? voices.find((x) => x.lang.startsWith("ko"));
    if (v) u.voice = v;
    synth.speak(u);
  } catch { }
}

export function stopSpeaking() {
  seq++;
  if (current) {
    current.pause();
    URL.revokeObjectURL(current.src);
    current = null;
  }
  try { window.speechSynthesis?.cancel(); } catch {  }
}

export async function speakText(text: string) {
  if (!text) return;
  stopSpeaking();
  const id = seq;
  if (!serverOff) {
    try {
      const res = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (res.status === 501) serverOff = true;
      else if (res.ok) {
        const url = URL.createObjectURL(await res.blob());
        if (id !== seq) return URL.revokeObjectURL(url); 
        const a = new Audio(url);
        current = a;
        a.onended = () => { URL.revokeObjectURL(url); if (current === a) current = null; };
        await a.play(); 
        return;
      }
    } catch {  }
  }
  if (id === seq) browserSpeak(text);
}
