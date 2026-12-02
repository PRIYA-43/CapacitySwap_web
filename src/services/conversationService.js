
import {
  addDoc,
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';

import { auth, db } from '../firebase/firebase';
import { getUserProfile } from './userService';

const CONVERSATIONS_COLLECTION = 'conversations';

function getConversationId(seekerUid, providerUid, machineId) {
  return `${seekerUid}_${providerUid}_${machineId}`;
}

function sortByTimestamp(items) {
  return items.sort((first, second) => {
    const firstTime =
      first.updatedAt?.toMillis?.() ||
      first.lastMessageAt?.toMillis?.() ||
      0;

    const secondTime =
      second.updatedAt?.toMillis?.() ||
      second.lastMessageAt?.toMillis?.() ||
      0;

    return secondTime - firstTime;
  });
}

export async function getOrCreateConversation(machine) {
  const seeker = auth.currentUser;

  if (!seeker) {
    throw new Error('Please log in to contact the provider.');
  }

  if (!machine?.id || !machine?.ownerUid) {
    throw new Error(
      'Machine information is incomplete. Provider UID or machine ID is missing.'
    );
  }

  if (machine.ownerUid === seeker.uid) {
    throw new Error('You cannot start a conversation with yourself.');
  }

  const seekerProfile = await getUserProfile(seeker.uid);

  if (!seekerProfile) {
    throw new Error('Your user profile could not be loaded.');
  }

  if (!seekerProfile.capabilities?.includes('seeker')) {
    throw new Error(
      'Your account is not authorized to contact providers.'
    );
  }

  const seekerPhone = String(seekerProfile.phone || '').trim();

  if (!seekerPhone) {
    throw new Error(
      'Please add your phone number in your company profile before contacting the provider.'
    );
  }

  const seekerName =
    seekerProfile.fullName ||
    seeker.displayName ||
    seeker.email ||
    'Seeker';

  const providerName = machine.providerName || 'Provider';

  const conversationId = getConversationId(
    seeker.uid,
    machine.ownerUid,
    machine.id
  );

  const conversationRef = doc(
    db,
    CONVERSATIONS_COLLECTION,
    conversationId
  );

  const existing = await getDoc(conversationRef);

  if (existing.exists()) {
    const existingData = existing.data();

    if (
      existingData.seekerUid !== seeker.uid ||
      existingData.providerUid !== machine.ownerUid ||
      existingData.machineId !== machine.id
    ) {
      throw new Error(
        'This conversation contains invalid participant information.'
      );
    }

    return {
      id: conversationId,
      ...existingData,
    };
  }

  const conversationData = {
    seekerUid: seeker.uid,
    providerUid: machine.ownerUid,

    seekerName,
    seekerPhone,

    providerName,
    providerPhone: '',

    machineId: machine.id,
    machineName: machine.name || 'Machine',

    lastMessage: '',
    lastMessageAt: null,

    unreadFor: [],

    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  await setDoc(conversationRef, conversationData);

  return {
    id: conversationId,
    ...conversationData,
  };
}

export async function getConversation(conversationId) {
  const user = auth.currentUser;

  if (!user) {
    throw new Error('Please log in to view conversations.');
  }

  if (!conversationId) {
    throw new Error('Conversation ID is required.');
  }

  const snapshot = await getDoc(
    doc(db, CONVERSATIONS_COLLECTION, conversationId)
  );

  if (!snapshot.exists()) {
    return null;
  }

  const conversation = snapshot.data();

  if (
    conversation.seekerUid !== user.uid &&
    conversation.providerUid !== user.uid
  ) {
    throw new Error(
      'You are not authorized to view this conversation.'
    );
  }

  return {
    id: snapshot.id,
    ...conversation,
  };
}

export function subscribeToConversations(role, onData, onError) {
  const user = auth.currentUser;

  if (!user) {
    throw new Error('Please log in to view conversations.');
  }

  if (!['seeker', 'provider'].includes(role)) {
    throw new Error('Invalid workspace.');
  }

  const field = role === 'seeker' ? 'seekerUid' : 'providerUid';

  const conversationsQuery = query(
    collection(db, CONVERSATIONS_COLLECTION),
    where(field, '==', user.uid)
  );

  return onSnapshot(
    conversationsQuery,
    (snapshot) => {
      const items = snapshot.docs.map((item) => ({
        id: item.id,
        ...item.data(),
      }));

      onData(sortByTimestamp(items));
    },
    onError
  );
}

export function subscribeToMessages(
  conversationId,
  onData,
  onError
) {
  if (!auth.currentUser) {
    throw new Error('Please log in to view messages.');
  }

  if (!conversationId) {
    throw new Error('Conversation ID is required.');
  }

  const messagesQuery = query(
    collection(
      db,
      CONVERSATIONS_COLLECTION,
      conversationId,
      'messages'
    ),
    orderBy('createdAt', 'desc'),
    limit(50)
  );

  return onSnapshot(
    messagesQuery,
    (snapshot) => {
      const messages = snapshot.docs
        .map((item) => ({
          id: item.id,
          ...item.data(),
        }))
        .reverse();

      onData(messages);
    },
    onError
  );
}

export async function sendMessage(conversationId, text) {
  const sender = auth.currentUser;

  if (!sender) {
    throw new Error('Please log in to send messages.');
  }

  const trimmedText = String(text || '').trim();

  if (!trimmedText) {
    throw new Error('Enter a message.');
  }

  if (trimmedText.length > 2000) {
    throw new Error(
      'Messages must be 2000 characters or fewer.'
    );
  }

  if (!conversationId) {
    throw new Error('Conversation ID is required.');
  }

  const conversationRef = doc(
    db,
    CONVERSATIONS_COLLECTION,
    conversationId
  );

  const snapshot = await getDoc(conversationRef);

  if (!snapshot.exists()) {
    throw new Error('Conversation not found.');
  }

  const conversation = snapshot.data();

  if (
    conversation.seekerUid !== sender.uid &&
    conversation.providerUid !== sender.uid
  ) {
    throw new Error(
      'You are not authorized to send messages in this conversation.'
    );
  }

  const receiverUid =
    conversation.seekerUid === sender.uid
      ? conversation.providerUid
      : conversation.seekerUid;

  await addDoc(
    collection(
      db,
      CONVERSATIONS_COLLECTION,
      conversationId,
      'messages'
    ),
    {
      senderUid: sender.uid,
      receiverUid,
      text: trimmedText,
      createdAt: serverTimestamp(),
      read: false,
    }
  );

  await updateDoc(conversationRef, {
    lastMessage: trimmedText,
    lastMessageAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    unreadFor: [receiverUid],
  });
}

export async function markConversationRead(conversationId) {
  const user = auth.currentUser;

  if (!user || !conversationId) {
    return;
  }

  const conversationRef = doc(
    db,
    CONVERSATIONS_COLLECTION,
    conversationId
  );

  const snapshot = await getDoc(conversationRef);

  if (!snapshot.exists()) {
    return;
  }

  const conversation = snapshot.data();

  if (
    conversation.seekerUid !== user.uid &&
    conversation.providerUid !== user.uid
  ) {
    return;
  }

  const unreadFor = Array.isArray(conversation.unreadFor)
    ? conversation.unreadFor.filter(
        (uid) => uid !== user.uid
      )
    : [];

  await updateDoc(conversationRef, {
    unreadFor,
  });
}

export async function ensureConversationProviderPhone(
  conversationId,
  phone
) {
  const user = auth.currentUser;

  if (!user || !phone || !conversationId) {
    return;
  }

  const conversationRef = doc(
    db,
    CONVERSATIONS_COLLECTION,
    conversationId
  );

  const snapshot = await getDoc(conversationRef);

  if (!snapshot.exists()) {
    return;
  }

  const conversation = snapshot.data();

  if (conversation.providerUid !== user.uid) {
    return;
  }

  if (conversation.providerPhone === phone) {
    return;
  }

  await updateDoc(conversationRef, {
    providerPhone: String(phone).trim(),
    updatedAt: serverTimestamp(),
  });
}
