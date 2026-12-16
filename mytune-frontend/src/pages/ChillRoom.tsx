import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { usePlayer, Track } from '../context/PlayerContext';
import { ambientMixer, type AmbientPreset } from '../lib/ambientMixer';
import { searchAllMusic } from '../lib/musicApi';
import type { RealtimeChannel } from '@supabase/supabase-js';

interface RoomMember {
  id: string;
  name: string;
}

interface ChatMessage {
  id: string;
  sender: string;
  text: string;
  time: string;
}

interface FloatingEmoji {
  id: string;
  emoji: string;
  left: number;
}

const AMBIENT_OPTIONS: { id: AmbientPreset; label: string; icon: string; desc: string }[] = [
  { id: 'rain', label: 'Soft Rain', icon: 'water_drop', desc: 'Gentle study rain' },
  { id: 'vinyl', label: 'Warm Vinyl', icon: 'album', desc: 'Lo-fi room crackle' },
  { id: 'night', label: 'Night Chill', icon: 'nights_stay', desc: 'Late-night breeze' },
];

const REACTION_EMOJIS = ['🔥', '💜', '🎧', '✨', '🫶', '🌙'];

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function parseRoomInput(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/chill\/([A-Za-z0-9]{4,12})/i);
  if (match) return match[1].toUpperCase();
  return trimmed.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 12);
}

export default function ChillRoom() {
  const { roomCode } = useParams<{ roomCode?: string }>();
  const navigate = useNavigate();
  const { currentTrack, isPlaying, progress, playTrack, pause, resume, seek } = usePlayer();

  // Ambient Mixer state
  const [ambientPreset, setAmbientPreset] = useState<AmbientPreset>(ambientMixer.getPreset());
  const [ambientVolume, setAmbientVolume] = useState<number>(ambientMixer.getVolume());

  // Room state
  const [joinInput, setJoinInput] = useState('');
  const [userName, setUserName] = useState('Student');
  const [userId, setUserId] = useState('anon');
  const [members, setMembers] = useState<RoomMember[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [floatingEmojis, setFloatingEmojis] = useState<FloatingEmoji[]>([]);
  const [connected, setConnected] = useState(false);

  // Quick in-room song picker
  const [songQuery, setSongQuery] = useState('');
  const [songResults, setSongResults] = useState<Track[]>([]);
  const [searchingSongs, setSearchingSongs] = useState(false);

  const channelRef = useRef<RealtimeChannel | null>(null);
  const suppressBroadcastRef = useRef(false);
  const currentTrackRef = useRef(currentTrack);
  const isPlayingRef = useRef(isPlaying);
  const progressRef = useRef(progress);

  useEffect(() => { currentTrackRef.current = currentTrack; }, [currentTrack]);
  useEffect(() => { isPlayingRef.current = isPlaying; }, [isPlaying]);
  useEffect(() => { progressRef.current = progress; }, [progress]);

  useEffect(() => {
    return ambientMixer.subscribe(() => {
      setAmbientPreset(ambientMixer.getPreset());
      setAmbientVolume(ambientMixer.getVolume());
    });
  }, []);

  useEffect(() => {
    supabase.auth.getUser().then(({ data: { user } }) => {
      if (user) {
        setUserId(user.id);
        setUserName(
          user.user_metadata?.full_name ||
          user.user_metadata?.username ||
          user.email?.split('@')[0] ||
          'Student'
        );
      }
    });
  }, []);

  const spawnReaction = (emoji: string) => {
    const id = `${Date.now()}-${Math.random()}`;
    const left = 15 + Math.random() * 70;
    setFloatingEmojis(prev => [...prev.slice(-12), { id, emoji, left }]);
    setTimeout(() => {
      setFloatingEmojis(prev => prev.filter(e => e.id !== id));
    }, 1800);
  };

  // Connect to Supabase Realtime Broadcast & Presence when inside a room
  useEffect(() => {
    if (!roomCode) {
      setConnected(false);
      setMembers([]);
      return;
    }

    const code = roomCode.toUpperCase();
    const channel = supabase.channel(`mytune-chill-${code}`, {
      config: {
        presence: { key: userId },
        broadcast: { self: false },
      },
    });

    channel
      .on('presence', { event: 'sync' }, () => {
        const state = channel.presenceState();
        const list: RoomMember[] = [];
        const seen = new Set<string>();
        Object.values(state).forEach((entries: any) => {
          (entries || []).forEach((entry: any) => {
            if (entry?.id && !seen.has(entry.id)) {
              seen.add(entry.id);
              list.push({ id: entry.id, name: entry.name || 'Friend' });
            }
          });
        });
        setMembers(list);
      })
      .on('broadcast', { event: 'sync_state' }, ({ payload }: any) => {
        if (!payload?.track) return;
        suppressBroadcastRef.current = true;
        const incomingTrack = payload.track as Track;
        if (currentTrackRef.current?.id !== incomingTrack.id) {
          playTrack(incomingTrack);
          toast(`🎧 ${payload.sender || 'Friend'} played ${incomingTrack.title}`);
        } else if (payload.isPlaying && !isPlayingRef.current) {
          resume();
        } else if (payload.isPlaying === false && isPlayingRef.current) {
          pause();
        }
        if (typeof payload.progress === 'number' && Math.abs(payload.progress - progressRef.current) > 4) {
          setTimeout(() => seek(payload.progress), 350);
        }
        setTimeout(() => { suppressBroadcastRef.current = false; }, 600);
      })
      .on('broadcast', { event: 'request_sync' }, () => {
        if (currentTrackRef.current) {
          channel.send({
            type: 'broadcast',
            event: 'sync_state',
            payload: {
              track: currentTrackRef.current,
              isPlaying: isPlayingRef.current,
              progress: progressRef.current,
              sender: userName,
            },
          });
        }
      })
      .on('broadcast', { event: 'chat' }, ({ payload }: any) => {
        if (!payload?.text) return;
        setMessages(prev => [...prev.slice(-30), payload as ChatMessage]);
      })
      .on('broadcast', { event: 'reaction' }, ({ payload }: any) => {
        if (payload?.emoji) spawnReaction(payload.emoji);
      })
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          setConnected(true);
          await channel.track({ id: userId, name: userName });
          // Ask existing listeners for the current track
          channel.send({ type: 'broadcast', event: 'request_sync', payload: {} });
        }
      });

    channelRef.current = channel;
    return () => {
      supabase.removeChannel(channel);
      channelRef.current = null;
      setConnected(false);
    };
  }, [roomCode, userId, userName]);

  // Broadcast track / play state changes when in a room
  useEffect(() => {
    if (!roomCode || !connected || !channelRef.current || !currentTrack) return;
    if (suppressBroadcastRef.current) return;

    channelRef.current.send({
      type: 'broadcast',
      event: 'sync_state',
      payload: {
        track: currentTrack,
        isPlaying,
        progress,
        sender: userName,
      },
    });
  }, [currentTrack?.id, isPlaying, roomCode, connected]);

  // Debounced song search inside Chill Room
  useEffect(() => {
    if (!songQuery.trim()) {
      setSongResults([]);
      setSearchingSongs(false);
      return;
    }
    let cancelled = false;
    const t = setTimeout(async () => {
      setSearchingSongs(true);
      const res = await searchAllMusic(songQuery);
      if (!cancelled) {
        setSongResults(res.slice(0, 8));
        setSearchingSongs(false);
      }
    }, 380);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [songQuery]);

  const handleCreateRoom = () => {
    const code = generateRoomCode();
    navigate(`/chill/${code}`);
  };

  const handleJoinRoom = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseRoomInput(joinInput);
    if (parsed.length < 4) {
      toast.error('Enter a valid room code or invite link');
      return;
    }
    navigate(`/chill/${parsed}`);
  };

  const copyRoomInvite = async () => {
    if (!roomCode) return;
    const url = `${window.location.origin}${window.location.pathname}#/chill/${roomCode.toUpperCase()}`;
    try {
      if (navigator.share) {
        await navigator.share({
          title: 'Chill with me on MyTune',
          text: `Join my MyTune Chill Room (${roomCode.toUpperCase()}) so we can listen together 🎧`,
          url,
        });
      } else {
        await navigator.clipboard.writeText(url);
        toast.success('Invite link copied! Send it to friends 💜');
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        await navigator.clipboard?.writeText(url).catch(() => {});
        toast.success('Invite link copied!');
      }
    }
  };

  const sendReaction = (emoji: string) => {
    spawnReaction(emoji);
    channelRef.current?.send({
      type: 'broadcast',
      event: 'reaction',
      payload: { emoji },
    });
  };

  const sendChat = (e: React.FormEvent) => {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text || !channelRef.current) return;
    const msg: ChatMessage = {
      id: `${Date.now()}-${Math.random()}`,
      sender: userName,
      text,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };
    setMessages(prev => [...prev.slice(-30), msg]);
    channelRef.current.send({ type: 'broadcast', event: 'chat', payload: msg });
    setChatInput('');
  };

  const renderAmbientMixerCard = () => (
    <section className="glass-card p-5 flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#D2EA7C]/15 flex items-center justify-center">
            <span className="material-symbols-outlined text-[#D2EA7C] text-xl">spa</span>
          </div>
          <div>
            <h2 className="text-base font-black text-white leading-tight">Peaceful Focus Mixer</h2>
            <p className="text-xs text-white/45">Layer calming sounds under your music while studying</p>
          </div>
        </div>
        {ambientPreset !== 'off' && (
          <button
            onClick={() => ambientMixer.stop()}
            className="text-xs font-bold px-3 py-1 rounded-full bg-white/10 text-white/70 hover:text-white"
          >
            Off
          </button>
        )}
      </div>

      <div className="grid grid-cols-3 gap-2.5">
        {AMBIENT_OPTIONS.map(opt => {
          const active = ambientPreset === opt.id;
          return (
            <button
              key={opt.id}
              onClick={() => ambientMixer.setPreset(opt.id)}
              className={`p-3 rounded-2xl border text-left transition-all active:scale-95 flex flex-col gap-1.5 ${
                active
                  ? 'bg-[#D2EA7C]/15 border-[#D2EA7C] text-[#D2EA7C]'
                  : 'bg-white/5 border-white/10 text-white/70 hover:bg-white/10'
              }`}
            >
              <span className="material-symbols-outlined text-2xl">{opt.icon}</span>
              <span className="text-xs font-bold leading-tight">{opt.label}</span>
              <span className="text-[10px] opacity-60 leading-tight hidden sm:block">{opt.desc}</span>
            </button>
          );
        })}
      </div>

      {ambientPreset !== 'off' && (
        <div className="flex items-center gap-3 pt-1">
          <span className="material-symbols-outlined text-white/50 text-lg">volume_down</span>
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            value={ambientVolume}
            onChange={(e) => ambientMixer.setVolume(Number(e.target.value))}
            className="flex-1 accent-[#D2EA7C] cursor-pointer"
          />
          <span className="text-xs font-bold text-[#D2EA7C] w-9 text-right">{Math.round(ambientVolume * 100)}%</span>
        </div>
      )}
    </section>
  );

  // ── Lobby View (no roomCode) ────────────────────────────────────────────────
  if (!roomCode) {
    return (
      <div className="inner-scroll h-full overflow-y-auto px-4 pt-6 w-full max-w-2xl mx-auto flex flex-col gap-6" style={{ paddingBottom: '130px' }}>
        <div>
          <span className="text-[11px] font-extrabold uppercase tracking-widest text-[#D2EA7C]">MyTune v2.0</span>
          <h1 className="text-3xl font-black text-white mt-0.5">Chill & Listen Together</h1>
          <p className="text-sm text-white/50 mt-1">Study peacefully with ambient soundscapes or start a live room to vibe with friends.</p>
        </div>

        {renderAmbientMixerCard()}

        {/* Listen Together Card */}
        <section className="glass-card p-6 flex flex-col gap-5">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-[#D2EA7C] flex items-center justify-center shadow-lg">
              <span className="material-symbols-outlined text-black text-2xl">diversity_3</span>
            </div>
            <div>
              <h2 className="text-lg font-black text-white">Live Friend Jam Room</h2>
              <p className="text-xs text-white/50">Play the same song in real time & send reactions</p>
            </div>
          </div>

          <button
            onClick={handleCreateRoom}
            className="w-full py-3.5 rounded-full font-extrabold text-sm text-black flex items-center justify-center gap-2 shadow-lg active:scale-95 transition-transform"
            style={{ background: 'linear-gradient(135deg, #D2EA7C 0%, #99C93C 100%)' }}
          >
            <span className="material-symbols-outlined text-xl">add_circle</span>
            Create a Chill Room
          </button>

          <div className="flex items-center gap-3 text-white/25 text-xs font-bold uppercase">
            <div className="flex-1 h-px bg-white/10" />
            or join a friend
            <div className="flex-1 h-px bg-white/10" />
          </div>

          <form onSubmit={handleJoinRoom} className="flex gap-2">
            <input
              value={joinInput}
              onChange={(e) => setJoinInput(e.target.value)}
              placeholder="Room code (e.g. VIBE42) or link..."
              className="flex-1 bg-white/5 border border-white/10 rounded-full px-4 py-3 text-sm text-white placeholder-white/30"
            />
            <button
              type="submit"
              className="px-6 py-3 rounded-full bg-white/15 hover:bg-white/25 text-white font-bold text-sm active:scale-95 transition-all"
            >
              Join
            </button>
          </form>
        </section>
      </div>
    );
  }

  // ── Inside Active Chill Room ────────────────────────────────────────────────
  return (
    <div className="inner-scroll h-full overflow-y-auto px-4 pt-5 w-full max-w-2xl mx-auto flex flex-col gap-5 relative" style={{ paddingBottom: '140px' }}>
      {/* Floating emoji reactions */}
      <div className="fixed inset-x-0 bottom-36 pointer-events-none z-[120] h-48 overflow-hidden">
        {floatingEmojis.map(item => (
          <span
            key={item.id}
            className="absolute bottom-0 text-3xl animate-bounce"
            style={{ left: `${item.left}%`, transition: 'transform 1.6s ease-out, opacity 1.6s ease-out' }}
          >
            {item.emoji}
          </span>
        ))}
      </div>

      {/* Room Header */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate('/chill')}
            className="w-9 h-9 rounded-full bg-white/10 flex items-center justify-center text-white/80 hover:text-white"
          >
            <span className="material-symbols-outlined text-lg">arrow_back</span>
          </button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-black text-white tracking-wide">Room {roomCode.toUpperCase()}</h1>
              <span className={`w-2 h-2 rounded-full ${connected ? 'bg-[#D2EA7C]' : 'bg-yellow-400 animate-pulse'}`} />
            </div>
            <p className="text-xs text-white/45">{members.length || 1} chilling live</p>
          </div>
        </div>

        <button
          onClick={copyRoomInvite}
          className="flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#D2EA7C] text-black font-extrabold text-xs shadow active:scale-95 transition-transform"
        >
          <span className="material-symbols-outlined text-base">share</span>
          Invite Friends
        </button>
      </div>

      {/* Live Listeners pills */}
      {members.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
          {members.map(m => (
            <div key={m.id} className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/10 border border-white/10 flex-shrink-0">
              <span className="w-5 h-5 rounded-full bg-[#D2EA7C] text-black text-[10px] font-black flex items-center justify-center">
                {m.name.slice(0, 1).toUpperCase()}
              </span>
              <span className="text-xs font-semibold text-white/85">{m.name}</span>
            </div>
          ))}
        </div>
      )}

      {/* Quick Song Search to play for the room */}
      <section className="glass-card p-4 flex flex-col gap-3">
        <div className="relative">
          <span className="material-symbols-outlined absolute left-3.5 top-1/2 -translate-y-1/2 text-white/40 text-lg">search</span>
          <input
            value={songQuery}
            onChange={(e) => setSongQuery(e.target.value)}
            placeholder="Pick a song to play for everyone..."
            className="w-full bg-white/5 border border-white/10 rounded-full py-2.5 pl-10 pr-9 text-sm text-white placeholder-white/35"
          />
          {songQuery && (
            <button
              onClick={() => setSongQuery('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-white/50 hover:text-white"
            >
              <span className="material-symbols-outlined text-base">close</span>
            </button>
          )}
        </div>

        {searchingSongs ? (
          <div className="flex justify-center py-4">
            <div className="w-5 h-5 border-2 border-[#D2EA7C] border-t-transparent rounded-full animate-spin" />
          </div>
        ) : songResults.length > 0 ? (
          <div className="flex flex-col gap-1.5 max-h-52 overflow-y-auto inner-scroll">
            {songResults.map(track => (
              <button
                key={track.id}
                onClick={() => {
                  playTrack(track);
                  setSongQuery('');
                  setSongResults([]);
                }}
                className="flex items-center gap-3 p-2 rounded-xl hover:bg-white/10 text-left transition-colors"
              >
                <img src={track.cover_url} alt="" className="w-10 h-10 rounded-lg object-cover flex-shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold text-white truncate">{track.title}</p>
                  <p className="text-xs text-white/45 truncate">{track.artist}</p>
                </div>
                <span className="material-symbols-outlined text-[#D2EA7C] text-xl">play_circle</span>
              </button>
            ))}
          </div>
        ) : null}
      </section>

      {/* Emoji Reactions Bar */}
      <div className="flex items-center justify-between gap-2 glass-card px-4 py-3">
        <span className="text-xs font-bold text-white/50 uppercase tracking-wider">Vibe</span>
        <div className="flex items-center gap-2">
          {REACTION_EMOJIS.map(em => (
            <button
              key={em}
              onClick={() => sendReaction(em)}
              className="w-9 h-9 rounded-full bg-white/5 hover:bg-white/15 flex items-center justify-center text-lg active:scale-125 transition-transform"
            >
              {em}
            </button>
          ))}
        </div>
      </div>

      {/* Live Room Chat */}
      <section className="glass-card p-4 flex flex-col gap-3">
        <h3 className="text-xs font-bold text-white/50 uppercase tracking-wider">Room Chat</h3>
        <div className="flex flex-col gap-2 max-h-44 overflow-y-auto inner-scroll">
          {messages.length === 0 ? (
            <p className="text-xs text-white/30 py-3 text-center">Say hi to your friends or drop a song request!</p>
          ) : (
            messages.map(m => (
              <div key={m.id} className="text-sm leading-snug">
                <span className="font-bold text-[#D2EA7C]">{m.sender}: </span>
                <span className="text-white/85">{m.text}</span>
                <span className="text-[10px] text-white/30 ml-2">{m.time}</span>
              </div>
            ))
          )}
        </div>
        <form onSubmit={sendChat} className="flex gap-2">
          <input
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            placeholder="Message the room..."
            className="flex-1 bg-white/5 border border-white/10 rounded-full px-4 py-2 text-sm text-white placeholder-white/30"
          />
          <button
            type="submit"
            className="px-4 py-2 rounded-full bg-[#D2EA7C] text-black font-bold text-xs active:scale-95"
          >
            Send
          </button>
        </form>
      </section>

      {renderAmbientMixerCard()}
    </div>
  );
}
