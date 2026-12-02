import { useEffect, useMemo, useRef, useState } from 'react';
import { Phone, Send } from 'lucide-react';
import { useParams, useSearchParams } from 'react-router-dom';
import { auth } from '../firebase/firebase';
import { getUserProfile } from '../services/userService';
import {
  markConversationRead,
  ensureConversationProviderPhone,
  sendMessage,
  subscribeToConversations,
  subscribeToMessages,
} from '../services/conversationService';

function formatTimestamp(value) {
  if (!value) return '';
  const date = value.toDate?.() || new Date(value);
  return date instanceof Date && !Number.isNaN(date.getTime())
    ? date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
    : '';
}

function Messages({ role }) {
  const { conversationId: routeConversationId } = useParams();
  const [searchParams] = useSearchParams();
  const initialConversationId = routeConversationId || searchParams.get('conversation') || '';

  const [conversations, setConversations] = useState([]);
  const [selectedId, setSelectedId] = useState(initialConversationId);
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const messageEndRef = useRef(null);

  useEffect(() => {
    setLoading(true);
    setError('');
    const unsubscribe = subscribeToConversations(
      role,
      (items) => {
        setConversations(items);
        setLoading(false);
        setSelectedId((current) => {
          if (items.some((item) => item.id === current)) return current;
          return items[0]?.id || '';
        });
      },
      (subscriptionError) => {
        setError(subscriptionError.message || 'Unable to load conversations.');
        setLoading(false);
      }
    );
    return unsubscribe;
  }, [role]);

  useEffect(() => {
    if (!selectedId) {
      setMessages([]);
      return undefined;
    }

    setMessagesLoading(true);
    setError('');
    markConversationRead(selectedId).catch((markError) => {
      console.error('Unable to mark conversation read:', markError);
    });

    const unsubscribe = subscribeToMessages(
      selectedId,
      (items) => {
        setMessages(items);
        setMessagesLoading(false);
        window.requestAnimationFrame(() => messageEndRef.current?.scrollIntoView({ block: 'end' }));
      },
      (subscriptionError) => {
        setError(subscriptionError.message || 'Unable to load messages.');
        setMessagesLoading(false);
      }
    );

    return unsubscribe;
  }, [selectedId]);

  useEffect(() => {
    if (role !== 'provider' || !selectedId) return;
    getUserProfile(auth.currentUser?.uid)
      .then((profile) => {
        if (profile?.phone) {
          ensureConversationProviderPhone(selectedId, profile.phone);
        }
      })
      .catch((profileError) => {
        console.error('Unable to load provider contact:', profileError);
      });
  }, [role, selectedId]);

  const selected = useMemo(
    () => conversations.find((conversation) => conversation.id === selectedId) || null,
    [conversations, selectedId]
  );

  const submitMessage = async (event) => {
    event.preventDefault();
    if (!selectedId || sending) return;
    try {
      setSending(true);
      setError('');
      await sendMessage(selectedId, text);
      setText('');
    } catch (sendError) {
      setError(sendError.message || 'Unable to send message.');
    } finally {
      setSending(false);
    }
  };

  const otherName = selected
    ? (role === 'seeker' ? selected.providerName : selected.seekerName)
    : '';
  const otherPhone = selected
    ? (role === 'seeker' ? selected.providerPhone : selected.seekerPhone)
    : '';

  return (
    <div className="seeker-page messages-page">
      <div className="dashboard-heading">
        <div>
          <span className="eyebrow-label">DIRECT COMMUNICATION</span>
          <h1>Messages</h1>
          <p>Chat securely with your {role === 'seeker' ? 'machine providers' : 'seeking companies'}.</p>
        </div>
      </div>

      {error && <p className="field-error" role="alert">{error}</p>}

      <div className="messages-layout provider-panel">
        <aside className="conversation-list" aria-label="Conversations">
          {loading ? (
            <p className="conversation-empty">Loading conversations...</p>
          ) : conversations.length === 0 ? (
            <p className="conversation-empty">No conversations yet.</p>
          ) : conversations.map((conversation) => {
            const unread = Array.isArray(conversation.unreadFor)
              && conversation.unreadFor.includes(auth.currentUser?.uid);
            const name = role === 'seeker' ? conversation.providerName : conversation.seekerName;
            return (
              <button
                type="button"
                key={conversation.id}
                className={`conversation-item ${conversation.id === selectedId ? 'active' : ''}`}
                onClick={() => setSelectedId(conversation.id)}
              >
                <div className="conversation-item-heading">
                  <strong>{name || 'User'}</strong>
                  {unread && <span className="conversation-unread" aria-label="Unread messages" />}
                </div>
                <small>{conversation.machineName || 'Machine'}</small>
                <p>{conversation.lastMessage || 'Start a conversation'}</p>
              </button>
            );
          })}
        </aside>

        <section className="chat-panel">
          {!selected ? (
            <div className="conversation-empty chat-empty">
              <h2>No conversation selected</h2>
              <p>{role === 'seeker' ? 'Open a machine and choose Contact Provider.' : 'A seeker can start a conversation from a machine listing.'}</p>
            </div>
          ) : (
            <>
              <header className="chat-header">
                <div>
                  <h2>{otherName}</h2>
                  <p>{selected.machineName}</p>
                </div>
                {otherPhone && (
                  <a className="chat-phone" href={`tel:${otherPhone}`}>
                    <Phone size={15} /> {otherPhone}
                  </a>
                )}
              </header>

              <div className="chat-history" aria-live="polite">
                {messagesLoading ? (
                  <p className="conversation-empty">Loading messages...</p>
                ) : messages.length === 0 ? (
                  <p className="conversation-empty">No messages yet. Start the conversation below.</p>
                ) : messages.map((message) => {
                  const outgoing = message.senderUid === auth.currentUser?.uid;
                  return (
                    <div key={message.id} className={`chat-message ${outgoing ? 'outgoing' : 'incoming'}`}>
                      <p>{message.text}</p>
                      <time>{formatTimestamp(message.createdAt)}</time>
                    </div>
                  );
                })}
                <div ref={messageEndRef} />
              </div>

              <form className="chat-compose" onSubmit={submitMessage}>
                <input
                  type="text"
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  placeholder="Type your message..."
                  maxLength={2000}
                  disabled={sending}
                />
                <button type="submit" className="btn btn-primary" disabled={sending || !text.trim()}>
                  <Send size={16} /> {sending ? 'Sending...' : 'Send'}
                </button>
              </form>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

export default Messages;
