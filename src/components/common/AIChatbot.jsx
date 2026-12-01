import { useEffect, useRef, useState } from 'react';
import { Bot, MessageCircle, RotateCcw, Send, Sparkles, X } from 'lucide-react';
import '../../styles/ai-chatbot.css';

const welcomeMessage = {
  id: 'welcome',
  role: 'assistant',
  content: "Hello! Welcome to CapacitySwap. I'm your AI assistant. How can I help you today?",
};

const quickQuestions = [
  'What is CapacitySwap?',
  'How can I find available manufacturing machines?',
  'How do I submit an RFQ?',
  'How can I become a machine provider?',
  'How does capacity sharing work?',
];

let nextMessageId = 0;

function createMessage(role, content) {
  nextMessageId += 1;
  return { id: nextMessageId, role, content };
}

function AIChatbot() {
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState([welcomeMessage]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const messagesEndRef = useRef(null);

  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [isOpen, messages, isLoading, error]);

  const sendMessage = async (text = input) => {
    const message = text.trim();
    if (!message || isLoading) return;

    const history = messages
      .filter((item) => item.id !== welcomeMessage.id)
      .map(({ role, content }) => ({ role, content }))
      .slice(-10);

    setMessages((current) => [...current, createMessage('user', message)]);
    setInput('');
    setError('');
    setIsLoading(true);

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, history }),
      });
      const data = await response.json().catch(() => null);

      if (!response.ok) {
        if (response.status === 404) {
          throw new Error('The chat service is not deployed at /api/chat. Deploy the branch that includes api/chat.js, then try again.');
        }

        const errorText = [
          data?.message,
          data?.error?.message,
          data?.error,
        ]
          .filter((item) => typeof item === 'string')
          .join(' ');

        if (
          (response.status === 401 || response.status === 403) &&
          data?.code !== 'NVIDIA_AUTH_ERROR' &&
          /protected deployment|protected by vercel authentication/i.test(errorText)
        ) {
          throw new Error('This Vercel deployment requires Vercel authentication. Sign in to Vercel or use the public production deployment.');
        }

        const apiError =
          typeof data?.error === 'string' ? data.error : errorText;
        throw new Error(
          apiError || `The chat service returned HTTP ${response.status}. Please try again.`
        );
      }

      if (typeof data?.reply !== 'string' || !data.reply.trim()) {
        throw new Error('The chat service returned an invalid response. Please try again.');
      }

      setMessages((current) => [
        ...current,
        createMessage('assistant', data.reply.trim()),
      ]);
    } catch (requestError) {
      setError(
        requestError?.name === 'TypeError'
          ? 'Could not reach /api/chat. Check the deployment and network connection, then try again.'
          : requestError instanceof Error
            ? requestError.message
            : 'The chat request failed unexpectedly. Please try again.'
      );
    } finally {
      setIsLoading(false);
    }
  };

  const restartConversation = () => {
    if (isLoading) return;
    setMessages([welcomeMessage]);
    setInput('');
    setError('');
  };

  return (
    <div className="capacityswap-chatbot">
      {isOpen && (
        <section
          className="capacityswap-chatbot__panel"
          aria-label="CapacitySwap AI assistant"
        >
          <header className="capacityswap-chatbot__header">
            <div className="capacityswap-chatbot__identity">
              <span className="capacityswap-chatbot__avatar" aria-hidden="true">
                <Bot size={20} />
              </span>
              <div>
                <h2>CapacitySwap Assistant</h2>
                <span>Manufacturing marketplace help</span>
              </div>
            </div>
            <div className="capacityswap-chatbot__actions">
              <button
                type="button"
                onClick={restartConversation}
                disabled={isLoading}
                aria-label="Restart conversation"
                title="Restart conversation"
              >
                <RotateCcw size={17} />
              </button>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                aria-label="Close chat"
                title="Close chat"
              >
                <X size={20} />
              </button>
            </div>
          </header>

          <div className="capacityswap-chatbot__messages" aria-live="polite">
            {messages.map((item) => (
              <div
                className={`capacityswap-chatbot__message capacityswap-chatbot__message--${item.role}`}
                key={item.id}
              >
                {item.role === 'assistant' && (
                  <span className="capacityswap-chatbot__message-icon" aria-hidden="true">
                    <Sparkles size={14} />
                  </span>
                )}
                <p>{item.content}</p>
              </div>
            ))}

            {messages.length === 1 && (
              <div className="capacityswap-chatbot__suggestions">
                <span>Popular questions</span>
                {quickQuestions.map((question) => (
                  <button
                    type="button"
                    key={question}
                    onClick={() => sendMessage(question)}
                    disabled={isLoading}
                  >
                    {question}
                  </button>
                ))}
              </div>
            )}

            {isLoading && (
              <div className="capacityswap-chatbot__message capacityswap-chatbot__message--assistant capacityswap-chatbot__loading" role="status">
                <span />
                <span />
                <span />
                <span className="capacityswap-chatbot__sr-only">Assistant is responding</span>
              </div>
            )}

            {error && (
              <p className="capacityswap-chatbot__error" role="alert">
                {error}
              </p>
            )}
            <div ref={messagesEndRef} />
          </div>

          <form
            className="capacityswap-chatbot__composer"
            onSubmit={(event) => {
              event.preventDefault();
              sendMessage();
            }}
          >
            <input
              type="text"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="Ask about manufacturing capacity..."
              aria-label="Message the CapacitySwap assistant"
              maxLength={4000}
              disabled={isLoading}
            />
            <button
              type="submit"
              aria-label="Send message"
              disabled={isLoading || !input.trim()}
            >
              <Send size={18} />
            </button>
          </form>
          <p className="capacityswap-chatbot__disclaimer">
            Informational assistant only. It can’t access accounts or live availability.
          </p>
        </section>
      )}

      <button
        type="button"
        className="capacityswap-chatbot__launcher"
        onClick={() => setIsOpen((open) => !open)}
        aria-label={isOpen ? 'Close AI chat' : 'Open AI chat'}
        aria-expanded={isOpen}
      >
        {isOpen ? <X size={24} /> : <MessageCircle size={25} />}
      </button>
    </div>
  );
}

export default AIChatbot;
