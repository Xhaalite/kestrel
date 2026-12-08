import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Lock,
  Paperclip,
  Send,
  ShieldCheck,
  Smile,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { decryptEncryptedPayload, type IdentityPrivateKey } from '../lib/hybridCrypto';
import { getRecipientKeyVerification, verifyAndPinRecipientKey } from '../lib/keyVerification';
import { validateMediaFile } from '../lib/media';
import {
  deleteDirectMessage,
  fetchConversationMessages,
  formatConversationId,
  sendEncryptedDirectMessage,
} from '../lib/socialApi';
import type { ConversationThread, DirectMessage, NotificationType, UserProfile } from '../types';
import { EmojiBoard } from './EmojiBoard';
import { MediaRenderer } from './MediaRenderer';
import { formatRelativeTime } from './PostCard';

interface DirectMessagesViewProps {
  currentUser: UserProfile;
  privateKey: IdentityPrivateKey | null;
  allUsers: UserProfile[];
  conversations: ConversationThread[];
  initialPeerUid?: string | null;
  onlineUids: Set<string>;
  typingByConv: Record<string, boolean>;
  onSendTyping: (recipientUid: string, convId: string, isTyping: boolean) => void;
  onPushNotify: (recipientUid: string, type: NotificationType, snippet: string) => void;
  onRequestUnlock: () => void;
}

interface DecryptedMessageItem {
  raw: DirectMessage;
  plaintext: string;
  decryptionKey: CryptoKey | null;
}

interface RecipientKeyStatus {
  uid: string;
  publicKeyJwk: string;
  fingerprint: string;
  verified: boolean;
  error: string | null;
}

export const DirectMessagesView: React.FC<DirectMessagesViewProps> = ({
  currentUser,
  privateKey,
  allUsers,
  conversations,
  initialPeerUid,
  onlineUids,
  typingByConv,
  onSendTyping,
  onPushNotify,
  onRequestUnlock,
}) => {
  const [selectedPeerUid, setSelectedPeerUid] = useState<string | null>(initialPeerUid || null);
  const [messages, setMessages] = useState<DecryptedMessageItem[]>([]);
  const [draft, setDraft] = useState('');
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showNewPicker, setShowNewPicker] = useState(false);
  const [showEmojiBoard, setShowEmojiBoard] = useState(false);
  const [userSearch, setUserSearch] = useState('');
  const [recipientKeyStatus, setRecipientKeyStatus] = useState<RecipientKeyStatus | null>(null);
  const [fingerprintInput, setFingerprintInput] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const draftRef = useRef<HTMLInputElement>(null);
  const draftSelectionRef = useRef({ start: 0, end: 0 });
  const messagesRef = useRef<{ convId: string; ids: string[] } | null>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const decryptedCacheRef = useRef(
    new Map<string, { fingerprint: string; item: DecryptedMessageItem }>(),
  );

  useEffect(() => {
    if (initialPeerUid) {
      setSelectedPeerUid(initialPeerUid);
    }
  }, [initialPeerUid]);

  useEffect(() => {
    setShowEmojiBoard(false);
  }, [selectedPeerUid]);

  const usersByUid = useMemo(() => {
    const map = new Map<string, UserProfile>();
    for (const u of allUsers) map.set(u.uid, u);
    return map;
  }, [allUsers]);

  const selectedPeer = selectedPeerUid ? usersByUid.get(selectedPeerUid) || null : null;
  const activeConvId = selectedPeerUid
    ? formatConversationId(currentUser.uid, selectedPeerUid)
    : null;
  const activeConv = conversations.find((c) => c.id === activeConvId) || null;
  const peerKeyStatus =
    selectedPeer &&
    recipientKeyStatus?.uid === selectedPeer.uid &&
    recipientKeyStatus.publicKeyJwk === selectedPeer.publicKeyJwk
      ? recipientKeyStatus
      : null;

  useEffect(() => {
    let active = true;
    setFingerprintInput('');
    setRecipientKeyStatus(null);
    if (!selectedPeer)
      return () => {
        active = false;
      };

    void getRecipientKeyVerification(selectedPeer.uid, selectedPeer.publicKeyJwk)
      .then(({ fingerprint, verified }) => {
        if (active) {
          setRecipientKeyStatus({
            uid: selectedPeer.uid,
            publicKeyJwk: selectedPeer.publicKeyJwk,
            fingerprint,
            verified,
            error: null,
          });
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setRecipientKeyStatus({
            uid: selectedPeer.uid,
            publicKeyJwk: selectedPeer.publicKeyJwk,
            fingerprint: '',
            verified: false,
            error: err instanceof Error ? err.message : 'Could not load recipient key status.',
          });
        }
      });
    return () => {
      active = false;
    };
  }, [selectedPeer?.uid, selectedPeer?.publicKeyJwk]);

  useEffect(() => {
    decryptedCacheRef.current.clear();
  }, [activeConvId, privateKey]);

  // Poll the authenticated messages endpoint while this conversation is open.
  useEffect(() => {
    if (!activeConvId || !privateKey || !selectedPeer) {
      setMessages([]);
      return;
    }
    let active = true;
    const refresh = async () => {
      try {
        const source = await fetchConversationMessages(activeConvId);
        const items = await Promise.all(
          source.map(async (raw) => {
            const fingerprint = `${raw.ciphertext}:${raw.iv}`;
            const cached = decryptedCacheRef.current.get(raw.id);
            if (cached?.fingerprint === fingerprint) return cached.item;
            let plaintext = '[Unable to decrypt]';
            let decryptionKey: CryptoKey | null = null;
            const peer = raw.senderUid === currentUser.uid ? selectedPeer : currentUser;
            try {
              const decrypted = await decryptEncryptedPayload(
                privateKey,
                currentUser.uid,
                peer.publicKeyJwk,
                raw.ciphertext,
                raw.iv,
              );
              plaintext = decrypted.plaintext;
              decryptionKey = decrypted.key;
            } catch {
              plaintext = '[Encrypted with another key]';
            }
            const item = { raw, plaintext, decryptionKey };
            decryptedCacheRef.current.set(raw.id, { fingerprint, item });
            return item;
          }),
        );
        if (!active) return;
        const messageIds = items.map(({ raw }) => raw.id);
        const previous = messagesRef.current;
        const isNewConversation = previous?.convId !== activeConvId;
        const hasNewMessages =
          !isNewConversation && messageIds.some((id) => !previous.ids.includes(id));
        const container = messagesContainerRef.current;
        const isNearBottom = container
          ? container.scrollHeight - container.scrollTop - container.clientHeight <= 100
          : true;
        messagesRef.current = { convId: activeConvId, ids: messageIds };
        setMessages(items);
        setError(null);
        if (isNewConversation || (hasNewMessages && isNearBottom)) {
          requestAnimationFrame(() => {
            bottomRef.current?.scrollIntoView({
              behavior: isNewConversation ? 'auto' : 'smooth',
            });
          });
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load messages.');
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 2500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [activeConvId, currentUser, privateKey, selectedPeer]);

  const handleDraftChange = (val: string) => {
    setDraft(val);
    if (selectedPeerUid && activeConvId) {
      onSendTyping(selectedPeerUid, activeConvId, val.length > 0);
    }
  };

  const handleEmojiSelect = (emoji: string) => {
    const { start, end } = draftSelectionRef.current;
    handleDraftChange(draft.slice(0, start) + emoji + draft.slice(end));
    setShowEmojiBoard(false);
    requestAnimationFrame(() => {
      draftRef.current?.focus();
      draftRef.current?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  };

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    setError(null);
    const f = e.target.files?.[0];
    if (!f) return;
    const res = validateMediaFile(f);
    if (!res.ok) {
      setError(res.error);
      e.target.value = '';
      return;
    }
    setMediaFile(f);
  };

  const handleVerifyRecipientKey = async () => {
    if (!selectedPeer) return;
    setError(null);
    try {
      const fingerprint = await verifyAndPinRecipientKey(
        selectedPeer.uid,
        selectedPeer.publicKeyJwk,
        fingerprintInput,
      );
      setRecipientKeyStatus({
        uid: selectedPeer.uid,
        publicKeyJwk: selectedPeer.publicKeyJwk,
        fingerprint,
        verified: true,
        error: null,
      });
      setFingerprintInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not verify recipient key.');
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPeer || !privateKey) return;
    if (!draft.trim() && !mediaFile) return;
    if (!peerKeyStatus?.verified) {
      setError(
        'Verify the recipient fingerprint through a separate trusted channel before sending.',
      );
      return;
    }

    setSending(true);
    setError(null);
    try {
      await sendEncryptedDirectMessage({
        sender: currentUser,
        recipient: selectedPeer,
        senderPrivateKey: privateKey,
        plaintext: draft,
        mediaFile,
        existingConversation: activeConv,
        onPushNotify,
      });
      setDraft('');
      setMediaFile(null);
      if (fileRef.current) fileRef.current.value = '';
      if (activeConvId) onSendTyping(selectedPeer.uid, activeConvId, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send encrypted message.');
    } finally {
      setSending(false);
    }
  };

  const handleDeleteMessage = async (msg: DirectMessage) => {
    try {
      await deleteDirectMessage(msg.convId, msg.id);
      setMessages((items) => items.filter((item) => item.raw.id !== msg.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete message.');
    }
  };

  const directoryCandidates = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return allUsers.filter(
      (u) =>
        u.uid !== currentUser.uid &&
        (!q || u.displayName.toLowerCase().includes(q) || u.handle.toLowerCase().includes(q)),
    );
  }, [allUsers, currentUser.uid, userSearch]);

  if (!privateKey) {
    return (
      <div className="p-8 text-center">
        <Lock className="w-8 h-8 mx-auto text-blue-600 dark:text-blue-400" />
        <h2 className="mt-3 font-display text-lg font-bold text-slate-900 dark:text-slate-100">
          Direct Messages are End-to-End Encrypted
        </h2>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
          Unlock your private encryption key to read and send E2EE direct messages across your
          devices.
        </p>
        <button
          type="button"
          onClick={onRequestUnlock}
          className="mt-4 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"
        >
          Unlock E2EE Vault
        </button>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-12 h-[calc(100vh-116px)] md:h-[calc(100vh-64px)]">
      {/* Left Thread List */}
      <div
        className={`md:col-span-5 border-r border-slate-200 dark:border-slate-800 flex flex-col min-h-0 ${
          selectedPeerUid ? 'hidden md:flex' : 'flex'
        }`}
      >
        <div className="p-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Encrypted Inbox
          </span>
          <button
            type="button"
            onClick={() => setShowNewPicker((v) => !v)}
            className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-blue-600 text-white hover:bg-blue-700 flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>New Chat</span>
          </button>
        </div>

        {showNewPicker && (
          <div className="p-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60">
            <input
              type="text"
              value={userSearch}
              onChange={(e) => setUserSearch(e.target.value)}
              placeholder="Find registered user..."
              className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <div className="mt-2 max-h-44 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800">
              {directoryCandidates.length === 0 ? (
                <p className="py-2 text-xs text-slate-500">No matching users.</p>
              ) : (
                directoryCandidates.map((u) => (
                  <button
                    key={u.uid}
                    type="button"
                    onClick={() => {
                      setSelectedPeerUid(u.uid);
                      setShowNewPicker(false);
                    }}
                    className="w-full py-2 px-1 flex items-center justify-between text-left hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {u.displayName}
                      </p>
                      <p className="text-[11px] text-slate-500 truncate">@{u.handle}</p>
                    </div>
                    <span className="text-[11px] text-blue-600 dark:text-blue-400 font-medium">
                      Chat
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
          {conversations.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">
              No direct message threads yet. Start an end-to-end encrypted chat with any registered
              user.
            </div>
          ) : (
            conversations.map((conv) => {
              const peerUid = conv.participants.find((id) => id !== currentUser.uid) || '';
              const peer = usersByUid.get(peerUid);
              const isSelected = peerUid === selectedPeerUid;
              const isOnline = onlineUids.has(peerUid);
              return (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => setSelectedPeerUid(peerUid)}
                  className={`w-full p-3.5 text-left flex items-center gap-3 transition-colors ${
                    isSelected
                      ? 'bg-blue-50/70 dark:bg-blue-950/30'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-900/50'
                  }`}
                >
                  <div className="w-10 h-10 rounded-full overflow-hidden bg-slate-200 dark:bg-slate-800 shrink-0 flex items-center justify-center text-sm font-semibold text-slate-700 dark:text-slate-200">
                    {peer?.avatarUrl ? (
                      <img
                        src={peer.avatarUrl}
                        alt={peer.displayName}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      (peer?.displayName || 'U').slice(0, 1).toUpperCase()
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {peer?.displayName || 'Member'}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                        {formatRelativeTime(conv.updatedAt)}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      <span className="truncate">@{peer?.handle || peerUid.slice(0, 8)}</span>
                      {isOnline && (
                        <>
                          <span>·</span>
                          <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                            Active
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right Active E2EE Thread */}
      <div
        className={`md:col-span-7 flex flex-col min-h-0 ${
          selectedPeerUid ? 'flex' : 'hidden md:flex'
        }`}
      >
        {!selectedPeer ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
            <ShieldCheck className="w-8 h-8 text-blue-600 dark:text-blue-400" />
            <p className="mt-3 text-sm font-medium text-slate-900 dark:text-slate-100">
              Select a conversation or start a new encrypted chat
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-xs">
              Every message and media file uses an ML-KEM-768 + X25519 hybrid key envelope.
            </p>
          </div>
        ) : (
          <>
            <div className="p-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={() => setSelectedPeerUid(null)}
                  className="md:hidden min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                    <span>{selectedPeer.displayName}</span>
                    <span className="text-xs font-normal text-slate-500">
                      @{selectedPeer.handle}
                    </span>
                  </div>
                  <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    E2EE · Key {peerKeyStatus?.verified ? 'verified' : 'not verified'}
                    {onlineUids.has(selectedPeer.uid) ? ' · Active now' : ''}
                  </p>
                </div>
              </div>
            </div>

            <div ref={messagesContainerRef} className="flex-1 overflow-y-auto p-4 space-y-3">
              {messages.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                  End-to-end encrypted channel established with @{selectedPeer.handle}. Say hello.
                </div>
              ) : (
                messages.map(({ raw, plaintext, decryptionKey }) => {
                  const mine = raw.senderUid === currentUser.uid;
                  return (
                    <div
                      key={raw.id}
                      className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className={`group max-w-[82%] rounded-2xl px-3.5 py-2.5 text-sm ${
                          mine
                            ? 'bg-blue-600 text-white'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        <p className="whitespace-pre-wrap break-words">{plaintext}</p>
                        <MediaRenderer
                          mediaUrl={raw.mediaUrl}
                          mediaType={raw.mediaType}
                          mediaName={raw.mediaName}
                          mediaIv={raw.mediaIv}
                          decryptionKey={decryptionKey}
                          allowImageDownload
                        />
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-400">
                        <span className="font-mono tabular-nums">
                          {formatRelativeTime(raw.createdAt)}
                        </span>
                        {mine && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteMessage(raw)}
                            title="Delete message"
                            className="hover:text-red-500"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
              {activeConvId && typingByConv[activeConvId] && (
                <p className="text-xs text-slate-500 dark:text-slate-400 italic">
                  @{selectedPeer.handle} is typing...
                </p>
              )}
              <div ref={bottomRef} />
            </div>

            <form
              onSubmit={handleSend}
              className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2"
            >
              {mediaFile && (
                <div className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs">
                  <span className="truncate text-slate-700 dark:text-slate-200">
                    Encrypted attachment: {mediaFile.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setMediaFile(null);
                      if (fileRef.current) fileRef.current.value = '';
                    }}
                    className="ml-2 text-slate-500 hover:text-slate-900 dark:hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {peerKeyStatus?.verified ? (
                <p className="text-xs text-emerald-700 dark:text-emerald-400">
                  Recipient key verified on this device · {peerKeyStatus.fingerprint}
                </p>
              ) : (
                <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100">
                  <p>
                    Before sending, compare this full fingerprint with @{selectedPeer.handle} using
                    a separate trusted channel. Do not rely on a fingerprint shown only by this
                    server.
                  </p>
                  {peerKeyStatus?.fingerprint ? (
                    <>
                      <p className="break-all font-mono">{peerKeyStatus.fingerprint}</p>
                      <label className="block">
                        Enter the independently obtained fingerprint to verify this key:
                        <input
                          type="text"
                          autoComplete="off"
                          maxLength={79}
                          value={fingerprintInput}
                          onChange={(event) => setFingerprintInput(event.target.value)}
                          className="mt-1 w-full rounded-lg border border-amber-400 bg-white px-2.5 py-2 font-mono text-slate-900 dark:border-amber-700 dark:bg-slate-950 dark:text-slate-100"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => void handleVerifyRecipientKey()}
                        disabled={!fingerprintInput.trim()}
                        className="rounded-lg bg-amber-800 px-3 py-1.5 font-semibold text-white disabled:opacity-50 dark:bg-amber-700"
                      >
                        Verify recipient key
                      </button>
                    </>
                  ) : (
                    <p>{peerKeyStatus?.error || 'Loading recipient key fingerprint…'}</p>
                  )}
                </div>
              )}

              {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}

              <div className="flex items-center gap-2">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*,audio/*,video/*"
                  onChange={handleFilePick}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  title="Attach encrypted image, audio, or video"
                  className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Paperclip className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const input = draftRef.current;
                    draftSelectionRef.current = {
                      start: input?.selectionStart ?? draft.length,
                      end: input?.selectionEnd ?? draft.length,
                    };
                    setShowEmojiBoard(true);
                  }}
                  aria-label="Add emoji"
                  title="Add emoji"
                  className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Smile className="w-4 h-4" />
                </button>
                <input
                  ref={draftRef}
                  type="text"
                  value={draft}
                  onChange={(e) => handleDraftChange(e.target.value)}
                  placeholder={`Message @${selectedPeer.handle} (E2EE)...`}
                  className="flex-1 min-w-0 px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
                <button
                  type="submit"
                  disabled={sending || !peerKeyStatus?.verified || (!draft.trim() && !mediaFile)}
                  className="min-h-[42px] px-4 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold flex items-center gap-1.5 shrink-0"
                >
                  <Send className="w-4 h-4" />
                  <span className="hidden sm:inline">Send</span>
                </button>
              </div>
            </form>
            {showEmojiBoard && (
              <EmojiBoard
                onEmojiSelect={handleEmojiSelect}
                onClose={() => {
                  setShowEmojiBoard(false);
                  draftRef.current?.focus();
                }}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
};
