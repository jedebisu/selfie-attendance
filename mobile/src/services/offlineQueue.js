import AsyncStorage from '@react-native-async-storage/async-storage';

const QUEUE_KEY = 'pending_clock_entries';
const FIELD_CHECK_QUEUE_KEY = 'pending_field_checks';

const generateLocalId = () => {
  return `offline_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
};

const getQueue = async () => {
  try {
    const data = await AsyncStorage.getItem(QUEUE_KEY);
    return data ? JSON.parse(data) : [];
  } catch (error) {
    console.error('Error reading queue:', error);
    return [];
  }
};

const saveQueue = async (queue) => {
  try {
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  } catch (error) {
    console.error('Error saving queue:', error);
  }
};

const addToQueue = async (entry) => {
  const queue = await getQueue();
  const newEntry = {
    localId: generateLocalId(),
    userId: entry.userId,
    status: entry.status,
    timestamp: entry.timestamp,
    latitude: entry.latitude,
    longitude: entry.longitude,
    photoPath: entry.photoPath,
    retryCount: 0,
    createdAt: new Date().toISOString()
  };
  queue.push(newEntry);
  await saveQueue(queue);
  return newEntry.localId;
};

const removeFromQueue = async (localId) => {
  const queue = await getQueue();
  const filtered = queue.filter(item => item.localId !== localId);
  await saveQueue(filtered);
};

const incrementRetry = async (localId) => {
  const queue = await getQueue();
  const updated = queue.map(item => {
    if (item.localId === localId) {
      return { ...item, retryCount: item.retryCount + 1 };
    }
    return item;
  });
  await saveQueue(updated);
};

const getQueueLength = async () => {
  const queue = await getQueue();
  return queue.length;
};

const clearQueue = async () => {
  await saveQueue([]);
};

// ---------------------------------------------------------------------------
// Field check offline draft queue (separate key from clock-entry queue)
// ---------------------------------------------------------------------------

const getFieldCheckQueue = async () => {
  try {
    const data = await AsyncStorage.getItem(FIELD_CHECK_QUEUE_KEY);
    return data ? JSON.parse(data) : [];
  } catch (error) {
    console.error('Error reading field check queue:', error);
    return [];
  }
};

const saveFieldCheckQueue = async (queue) => {
  try {
    await AsyncStorage.setItem(FIELD_CHECK_QUEUE_KEY, JSON.stringify(queue));
  } catch (error) {
    console.error('Error saving field check queue:', error);
  }
};

const addFieldCheckDraft = async (entry) => {
  const queue = await getFieldCheckQueue();
  const newEntry = {
    localId: generateLocalId(),
    napId: entry.napId,
    selfieUri: entry.selfieUri,
    siteUri: entry.siteUri,
    additionalPhotoUris: entry.additionalPhotoUris || [],
    issues: entry.issues || [],
    severity: entry.severity,
    notes: entry.notes,
    latitude: entry.latitude,
    longitude: entry.longitude,
    accuracy_m: entry.accuracy_m,
    retryCount: 0,
    createdAt: new Date().toISOString()
  };
  queue.push(newEntry);
  await saveFieldCheckQueue(queue);
  return newEntry.localId;
};

const removeFieldCheckDraft = async (localId) => {
  const queue = await getFieldCheckQueue();
  const filtered = queue.filter(item => item.localId !== localId);
  await saveFieldCheckQueue(filtered);
};

const incrementFieldCheckRetry = async (localId) => {
  const queue = await getFieldCheckQueue();
  const updated = queue.map(item => {
    if (item.localId === localId) {
      return { ...item, retryCount: item.retryCount + 1 };
    }
    return item;
  });
  await saveFieldCheckQueue(updated);
};

const getFieldCheckDraftCount = async () => {
  const queue = await getFieldCheckQueue();
  return queue.length;
};

const clearFieldCheckQueue = async () => {
  await saveFieldCheckQueue([]);
};

export {
  getQueue, addToQueue, removeFromQueue, incrementRetry, getQueueLength, clearQueue,
  getFieldCheckQueue, addFieldCheckDraft, removeFieldCheckDraft, incrementFieldCheckRetry, getFieldCheckDraftCount, clearFieldCheckQueue,
};
export default {
  getQueue, addToQueue, removeFromQueue, incrementRetry, getQueueLength, clearQueue,
  getFieldCheckQueue, addFieldCheckDraft, removeFieldCheckDraft, incrementFieldCheckRetry, getFieldCheckDraftCount, clearFieldCheckQueue,
};
