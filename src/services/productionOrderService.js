import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  where,
   writeBatch
} from 'firebase/firestore';

import { auth, db } from '../firebase/firebase';
import { getUserProfile } from './userService';

import {
  getMarketplaceMachines,
  isMachineActive,
  isMachineAvailable,
} from './machineService';

import { calculateAllocation } from './productionOrderMatching';

import {
  calculateTaskSchedule,
  normalizeWorkingDays,
} from './productionOrderScheduling.js';

const ORDERS_COLLECTION = 'productionOrders';
const TASKS_COLLECTION = 'orderTasks';
const RESERVATIONS_COLLECTION = 'machineCapacityReservations';

function firestoreReadError(error, operation, collectionName, queryDescription) {
  return {
    code: error?.code || 'unknown',
    message: error?.message || 'Unknown Firestore error.',
    operation,
    collection: collectionName,
    query: queryDescription,
  };
}

function positiveNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function localDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');

  return `${year}-${month}-${day}`;
}

function normalizeMaterials(value) {
  if (Array.isArray(value)) {
    return value.map(item => String(item).trim()).filter(Boolean);
  }

  return String(value || '')
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
}

function matchesCategory(machine, category) {
  const normalize = value =>
    String(value || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');

  return normalize(machine.category) === normalize(category);
}

function hasMaterialCompatibility(machine, requiredMaterials) {
  if (!requiredMaterials.length) return true;

  const machineMaterials = normalizeMaterials(machine.materials)
    .map(item => item.toLowerCase().replace(/[^a-z0-9]/g, ''));

  return requiredMaterials.every(required => {
    const requested = required.toLowerCase().replace(/[^a-z0-9]/g, '');

    return machineMaterials.some(
      supported =>
        supported === requested ||
        supported.includes(requested) ||
        requested.includes(supported)
    );
  });
}

async function getReservations(machines) {
  const reservations = {};

  await Promise.all(
    machines.map(async machine => {
      const snapshot = await getDoc(
        doc(db, RESERVATIONS_COLLECTION, machine.id)
      );

      if (snapshot.exists()) {
        reservations[machine.id] = snapshot.data();
      }
    })
  );

  return reservations;
}

export async function getProductionOrderPreview(order) {
  const seeker = auth.currentUser;
  if (!seeker) {
    throw new Error('Please log in to review production order capacity.');
  }

  let machines;
  try {
    machines = await getMarketplaceMachines();
  } catch (error) {
    throw new Error(
      `Unable to retrieve provider machines from Firestore: ${error?.message || 'Unknown Firestore error.'}`,
      { cause: error }
    );
  }

  let reservations;
  try {
    reservations = await getReservations(machines);
  } catch (error) {
    throw new Error(
      `Unable to retrieve machine capacity reservations from Firestore: ${error?.message || 'Unknown Firestore error.'}`,
      { cause: error }
    );
  }

  try {
    return calculateAllocation(order, machines, {
      seekerUid: seeker.uid,
      reservations,
    });
  } catch (error) {
    throw new Error(
      `Unable to calculate production order allocation: ${error?.message || 'Unknown calculation error.'}`,
      { cause: error }
    );
  }
}

export async function confirmProductionOrder(
  order,
  preview,
  _confirmationId
) {

  const seeker = auth.currentUser;

  if (!seeker) {
    throw new Error('Please log in to confirm a production order.');
  }

  const profile = await getUserProfile(seeker.uid);

  if (!profile?.capabilities?.includes('seeker')) {
    throw new Error(
      'Your account is not authorized to create production orders.'
    );
  }

  const totalQuantity = positiveNumber(order.totalQuantity);

  if (
    !totalQuantity ||
    !Number.isInteger(totalQuantity) ||
    !Array.isArray(preview?.tasks) ||
    !preview.tasks.length ||
    positiveNumber(preview.allocatedQuantity) <= 0
  ) {
    throw new Error(
      'No quantity is allocated. Review capacity before confirming.'
    );
  }

  const previewAllocatedQuantity = preview.tasks.reduce(
    (sum, task) => sum + positiveNumber(task.allocatedQuantity),
    0
  );


  if (
    previewAllocatedQuantity > totalQuantity ||
    previewAllocatedQuantity !== positiveNumber(preview.allocatedQuantity)
  ) {
    throw new Error(
    'The allocation preview is inconsistent with the production quantity.'
    );
  }

  const unitPrice = Number(order.unitPrice);

if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
  throw new Error('Enter a valid product unit price.');
}

const unitPriceMinor = Math.round(unitPrice * 100);

const totalOrderPrice = Number(
  ((unitPriceMinor * totalQuantity) / 100).toFixed(2)
);

const allocatedOrderPrice = Number(
  ((unitPriceMinor * previewAllocatedQuantity) / 100).toFixed(2)
);

  const deadline = String(order.deadline || '');

  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(deadline) ||
    Number.isNaN(new Date(`${deadline}T00:00:00.000Z`).getTime()) ||
    new Date(`${deadline}T00:00:00.000Z`).toISOString().slice(0, 10) !== deadline ||
    deadline < localDateString()
  ) {
    throw new Error(
      'Choose a valid completion deadline today or later.'
    );
  }

  const distinctMachineIds = new Set(
    preview.tasks.map(task => task.machineId)
  );

  if (distinctMachineIds.size !== preview.tasks.length) {
    throw new Error(
      'The preview contains duplicate machine allocations.'
    );
  }

  let confirmationToken;
  if (typeof _confirmationId === 'string' && _confirmationId.trim()) {
    confirmationToken = _confirmationId.trim();
  } else if (_confirmationId == null || _confirmationId === '') {
    confirmationToken = doc(collection(db, ORDERS_COLLECTION)).id;
  } else {
    throw new Error('The production order confirmation ID is invalid.');
  }

  if (confirmationToken.includes('/')) {
    throw new Error('The production order confirmation ID is invalid.');
  }

  
  const orderId = `${seeker.uid}_${confirmationToken}`;
  const orderRef = doc(db, ORDERS_COLLECTION, orderId);
  const attemptedWrites = [];
  let transactionPhase = 'read';

  try {
    await runTransaction(db, async transaction => {
      attemptedWrites.length = 0;
      transactionPhase = 'read';

      const existingOrderSnapshot = await transaction.get(orderRef);
      if (existingOrderSnapshot.exists()) {
        const existingOrder = existingOrderSnapshot.data();
        const sameSubmission =
          existingOrder.seekerUid === seeker.uid
          && existingOrder.orderId === orderId
          && existingOrder.confirmationId === orderId
          && existingOrder.title === String(order.title || '').trim()
          && existingOrder.description === String(order.description || '').trim()
          && existingOrder.machineCategory === String(order.machineCategory || '').trim()
          && JSON.stringify(existingOrder.requiredMaterials)
            === JSON.stringify(normalizeMaterials(order.requiredMaterials))
          && existingOrder.totalQuantity === totalQuantity
          && existingOrder.unitPrice === unitPrice
          && existingOrder.deadline === deadline;

        if (!sameSubmission) {
          throw new Error(
            'This confirmation ID already belongs to a different production order.'
          );
        }

        return;
      }

      const snapshots = await Promise.all(
        preview.tasks.map(async previewTask => {
          const machineRef = doc(db, 'machines', previewTask.machineId);

          const reservationRef = doc(
            db,
            RESERVATIONS_COLLECTION,
            previewTask.machineId
          );

          const [machineSnapshot, reservationSnapshot] =
            await Promise.all([
              transaction.get(machineRef),
              transaction.get(reservationRef),
            ]);

          return {
            previewTask,
            reservationRef,
            machineSnapshot,
            reservationSnapshot,
          };
        })
      );

    let remainingQuantity = totalQuantity;
    const allocations = [];

    for (const item of snapshots) {
      if (!item.machineSnapshot.exists()) {
        throw new Error(
          `Machine ${item.previewTask.machineName} no longer exists.`
        );
      }

      const machine = {
        id: item.machineSnapshot.id,
        ...item.machineSnapshot.data(),
      };

      if (machine.ownerUid === seeker.uid) {
        throw new Error('You cannot allocate your own machine.');
      }

      if (!isMachineActive(machine)) {
        throw new Error(
          `Machine ${machine.name || machine.id} is inactive.`
        );
      }

      if (!isMachineAvailable(machine)) {
        throw new Error(
          `Machine ${machine.name || machine.id} is unavailable.`
        );
      }

      if (!matchesCategory(machine, order.machineCategory)) {
        throw new Error(
          `Machine ${machine.name || machine.id} no longer matches the category.`
        );
      }

      if (
        !hasMaterialCompatibility(
          machine,
          normalizeMaterials(order.requiredMaterials)
        )
      ) {
        throw new Error(
          `Machine ${machine.name || machine.id} does not support all required materials.`
        );
      }

      const throughput = positiveNumber(
        machine.productionCapacityPerHour
      );

      const workingHours = positiveNumber(machine.hours);

      if (!throughput || !workingHours) {
        throw new Error(
          `Machine ${machine.name || machine.id} needs valid production capacity and working hours.`
        );
      }

      const reservation = item.reservationSnapshot.data() || {};

      const reservedUnits = positiveNumber(reservation.reservedUnits);
      const reservedHours = positiveNumber(reservation.reservedHours);

      const remainingHours = Math.max(
        0,
        workingHours - reservedHours
      );

      const availableUnits = Math.min(
        Math.floor(throughput * remainingHours + 1e-8),
        Math.max(
          0,
          Math.floor(throughput * workingHours) - reservedUnits
        )
      );

      const requestedForMachine = positiveNumber(
        item.previewTask.allocatedQuantity
      );

      const allocatedQuantity = Math.min(
        remainingQuantity,
        requestedForMachine,
        availableUnits
      );

      if (!allocatedQuantity) continue;

      const exactEstimatedHours = allocatedQuantity / throughput;

      const estimatedHours = Number(
        exactEstimatedHours.toFixed(2)
      );

      const schedule = calculateTaskSchedule({
        machine,
        allocatedQuantity,
        deadline,
        today: localDateString(),
        reservedHours,
      });

      if (!schedule.deadlineFeasible) {
        throw new Error(
          `Machine ${machine.name || machine.id} cannot complete the allocation before the deadline.`
        );
      }

      if (!normalizeWorkingDays(machine.schedule).length) {
        throw new Error(
          `Machine ${machine.name || machine.id} has no working schedule.`
        );
      }

      allocations.push({
        machine,
        reservationRef: item.reservationRef,
        reservationExists: item.reservationSnapshot.exists(),
        reservation,
        allocatedQuantity,
        estimatedHours,
        exactEstimatedHours,
        schedule,
        suggestedStartDate:
          schedule.scheduledStartDate || localDateString(),
        suggestedCompletionDate:
          schedule.scheduledCompletionDate || deadline,
        matchingReason: item.previewTask.matchingReason,
      });

      remainingQuantity -= allocatedQuantity;
    }

    const allocatedQuantity = allocations.reduce(
      (sum, allocation) => sum + allocation.allocatedQuantity,
      0
    );

    if (!allocatedQuantity) {
      throw new Error('No production capacity remains.');
    }

    if (allocatedQuantity > totalQuantity) {
      throw new Error('Allocation exceeds the original production quantity.');
    }

    const providerUids = [
      ...new Set(
        allocations.map(allocation => allocation.machine.ownerUid)
      ),
    ];
    // Calculate the total allocated quantity and price for each provider.
const providerPriceBreakdown = {};

for (const allocation of allocations) {
  const providerUid = allocation.machine.ownerUid;

  const taskTotalPrice = Number(
    ((unitPriceMinor * allocation.allocatedQuantity) / 100).toFixed(2)
  );

  if (!providerPriceBreakdown[providerUid]) {
    providerPriceBreakdown[providerUid] = {
      providerUid,
      allocatedQuantity: 0,
      unitPrice,
      totalPrice: 0,
      taskCount: 0,
    };
  }

  providerPriceBreakdown[providerUid].allocatedQuantity +=
    allocation.allocatedQuantity;

  providerPriceBreakdown[providerUid].totalPrice = Number(
    (
      providerPriceBreakdown[providerUid].totalPrice +
      taskTotalPrice
    ).toFixed(2)
  );

  providerPriceBreakdown[providerUid].taskCount += 1;
}

    attemptedWrites.push(`set ${ORDERS_COLLECTION}/${orderId}`);
    transactionPhase = 'commit';
    transaction.set(orderRef, {
      orderId,
      confirmationId: orderId,
      seekerUid: seeker.uid,
      providerUids,

      title: String(order.title || '').trim(),
      description: String(order.description || '').trim(),
      machineCategory: String(order.machineCategory || '').trim(),

      requiredMaterials: normalizeMaterials(order.requiredMaterials),

     totalQuantity,

// Unit price entered by the seeker.
unitPrice,

// Total price for the complete requested quantity.
totalOrderPrice,

// Total price for the currently allocated quantity.
allocatedOrderPrice,

// Provider-wise price distribution.
providerPriceBreakdown: Object.values(providerPriceBreakdown),
      estimatedTotalHours: positiveNumber(
        order.estimatedTotalHours
      ),

      deadline,
      location: String(order.location || '').trim(),

      additionalRequirements: String(
        order.additionalRequirements || ''
      ).trim(),

      status: 'pending_provider_acceptance',

      providerAcceptance: {
        required: allocations.length,
        accepted: 0,
        rejected: 0,
        notResponded: allocations.length,
      },

      bookingReferences: [],
      overallProgressPercentage: 0,
      completedQuantity: 0,
      allocatedQuantity,
      remainingQuantity: totalQuantity - allocatedQuantity,

      scheduleSummary: {
        totalProductionQuantity: totalQuantity,
        totalAllocatedQuantity: allocatedQuantity,
        numberOfProviders: providerUids.length,
        numberOfTasks: allocations.length,

        totalEstimatedProductionHours: Number(
          allocations
            .reduce(
              (sum, allocation) =>
                sum + allocation.exactEstimatedHours,
              0
            )
            .toFixed(2)
        ),

        expectedCompletionDate:
          allocations
            .map(allocation => allocation.schedule.scheduledCompletionDate)
            .filter(Boolean)
            .sort()
            .at(-1) || deadline,

        deadlineFeasible: allocations.every(
          allocation => allocation.schedule.deadlineFeasible
        ),
      },

      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    for (const allocation of allocations) {
      const machine = allocation.machine;

      const taskId = `${orderId}_${machine.id}`;

      const taskRef = doc(db, TASKS_COLLECTION, taskId);

      attemptedWrites.push(`set ${TASKS_COLLECTION}/${taskId}`);
      transaction.set(taskRef, {
        taskId,
        orderId,

        seekerUid: seeker.uid,
        providerUid: machine.ownerUid,
        machineId: machine.id,

        // Store order information directly in the task.
        productName: String(order.title || '').trim(),
        productDescription: String(order.description || '').trim(),
        requiredMaterials: normalizeMaterials(order.requiredMaterials),
        productionLocation: String(order.location || '').trim(),
        additionalRequirements: String(
          order.additionalRequirements || ''
        ).trim(),

        requiredDeadline: deadline,

        // Store machine information to avoid unnecessary reads.
        machineName: String(machine.name || ''),
        machineManufacturer: String(machine.manufacturer || ''),
        machineModel: String(machine.model || ''),
        machineCategory: String(machine.category || ''),
        productionCapacityPerHour: positiveNumber(
          machine.productionCapacityPerHour
        ),

        seekerName: String(
          profile.fullName ||
          profile.name ||
          profile.email ||
          'Seeker'
        ),

        seekerCompanyName: String(profile.companyName || ''),

        allocatedQuantity: allocation.allocatedQuantity,

// Keep both names for compatibility with existing UI.
unitPrice,
productUnitPrice: unitPrice,

// Price for this machine's allocation.
taskTotalPrice: Number(
  ((unitPriceMinor * allocation.allocatedQuantity) / 100).toFixed(2)
),

// Combined price for all tasks assigned to this provider.
providerTotalPrice:
  providerPriceBreakdown[machine.ownerUid].totalPrice,
// Total price for this provider's machine allocation.
taskTotalPrice: Number(
  ((unitPriceMinor * allocation.allocatedQuantity) / 100).toFixed(2)
),

// Total price across all tasks assigned to this provider.
providerTotalPrice:
  providerPriceBreakdown[machine.ownerUid].totalPrice,
        estimatedHours: allocation.estimatedHours,

        suggestedStartDate: allocation.suggestedStartDate,
        suggestedCompletionDate: allocation.suggestedCompletionDate,

        scheduledStartDate: allocation.schedule.scheduledStartDate,
        scheduledCompletionDate: allocation.schedule.scheduledCompletionDate,

        scheduledWorkingDays: allocation.schedule.scheduledWorkingDays,
        scheduledHours: allocation.schedule.scheduledHours,
        scheduledWorkingHours: allocation.schedule.scheduledWorkingHours,

        estimatedProductionHours:
          allocation.schedule.estimatedProductionHours,

        schedulingStatus: allocation.schedule.schedulingStatus,
        schedulingReason: allocation.schedule.schedulingReason,
        deadlineFeasible: allocation.schedule.deadlineFeasible,

        scheduleGeneratedAt: serverTimestamp(),

        status: 'assigned',

        matchingReason: allocation.matchingReason,

        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const reservedUnits =
        positiveNumber(allocation.reservation.reservedUnits) +
        allocation.allocatedQuantity;

      const reservedHours = Number(
        (
          positiveNumber(allocation.reservation.reservedHours) +
          allocation.exactEstimatedHours
        ).toFixed(8)
      );

      const reservationData = {
        machineId: machine.id,
        reservedUnits,
        reservedHours,

        activeReservations: {
          ...(allocation.reservation.activeReservations || {}),
          [taskId]: {
            orderId,
            reservedUnits: allocation.allocatedQuantity,
            reservedHours: Number(
              allocation.exactEstimatedHours.toFixed(8)
            ),
          },
        },

        lastOrderId: orderId,
        lastTaskId: taskId,
        lastAllocatedQuantity: allocation.allocatedQuantity,
        updatedAt: serverTimestamp(),
      };

      if (allocation.reservationExists) {
        attemptedWrites.push(
          `update ${RESERVATIONS_COLLECTION}/${machine.id}`
        );
        transaction.update(
          allocation.reservationRef,
          reservationData
        );
      } else {
        attemptedWrites.push(
          `create ${RESERVATIONS_COLLECTION}/${machine.id}`
        );
        transaction.set(
          allocation.reservationRef,
          reservationData
        );
      }
    }
    });
  } catch (error) {
    if (!error?.code) {
      throw error;
    }

    const failedStage = attemptedWrites.length
      ? 'commit'
      : transactionPhase;
    const writes = attemptedWrites.length
      ? attemptedWrites.join(', ')
      : `${ORDERS_COLLECTION}/${orderId}, ${TASKS_COLLECTION}, and ${RESERVATIONS_COLLECTION}`;
    const originalMessage =
      error.message || 'Unknown Firestore error.';
    const submissionError = new Error(
      `Firestore transaction ${failedStage} failed (${error.code}). ` +
      `Attempted writes: ${writes}. ` +
      `Firestore reports this at transaction level and does not identify ` +
      `which individual write was rejected. Original error: ${originalMessage}`
    );
    submissionError.code = error.code;
    submissionError.operation = `transaction ${failedStage}`;
    submissionError.collection =
      `${ORDERS_COLLECTION}, ${TASKS_COLLECTION}, ${RESERVATIONS_COLLECTION}`;
    submissionError.cause = error;
    throw submissionError;
  }

  return orderId;
}

// --------------------------------------------------
// SEEKER: PRODUCTION ORDERS
// --------------------------------------------------

export function subscribeToSeekerProductionOrders(onData, onError) {
  const seeker = auth.currentUser;

  if (!seeker) {
    throw new Error('Please log in to view production orders.');
  }

  const productionQuery = query(
    collection(db, ORDERS_COLLECTION),
    where('seekerUid', '==', seeker.uid)
  );

  return onSnapshot(
    productionQuery,
    snapshot => {
      const orders = snapshot.docs.map(item => ({
        id: item.id,
        ...item.data(),
      }));

      orders.sort(
        (a, b) =>
          (b.createdAt?.toMillis?.() || 0) -
          (a.createdAt?.toMillis?.() || 0)
      );

      onData(orders);
    },
    error =>
      onError(
        firestoreReadError(
          error,
          'listen',
          ORDERS_COLLECTION,
          'seekerUid == authenticated seeker UID'
        )
      )
  );
}

// --------------------------------------------------
// PROVIDER: ASSIGNED PRODUCTION TASKS
// --------------------------------------------------


export function subscribeToProviderProductionTasks(onData, onError) {
  const provider = auth.currentUser;

  if (!provider) {
    throw new Error('Please log in to view production tasks.');
  }

  // Read only tasks assigned to the authenticated provider.
  // Do not query productionOrders from the provider dashboard.
  const taskQuery = query(
    collection(db, TASKS_COLLECTION),
    where('providerUid', '==', provider.uid)
  );

  const machineCache = new Map();
  let taskItems = [];
  let generation = 0;

  const getCachedMachine = (machineId) => {
    if (!machineId) return Promise.resolve(null);

    if (!machineCache.has(machineId)) {
      const machinePromise = getDoc(
        doc(db, 'machines', machineId)
      )
        .then((snapshot) =>
          snapshot.exists()
            ? { id: snapshot.id, ...snapshot.data() }
            : null
        )
        .catch((error) => {
          machineCache.delete(machineId);
          throw error;
        });

      machineCache.set(machineId, machinePromise);
    }

    return machineCache.get(machineId);
  };

  const emitTasks = async () => {
    const currentGeneration = ++generation;

    const machineIds = [
      ...new Set(
        taskItems.map((task) => task.machineId).filter(Boolean)
      ),
    ];

    const machineReads = await Promise.allSettled(
      machineIds.map(getCachedMachine)
    );

    const machinesById = new Map();
    const hydrationErrors = [];

    machineReads.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        machinesById.set(machineIds[index], result.value);
      } else {
        hydrationErrors.push(
          firestoreReadError(
            result.reason,
            'get',
            'machines',
            `Machine document: ${machineIds[index]}`
          )
        );
      }
    });

    const tasks = taskItems.map((task) => {
      const machine = machinesById.get(task.machineId) || null;

      return {
        ...task,

        // Parent order information is already copied into new tasks.
        // Use task fields as the source of truth.
        order: null,
        machine,

        productName:
          task.productName ||
          task.title ||
          'Production task',

        productDescription:
          task.productDescription ||
          task.description ||
          '',

        requiredMaterials:
          task.requiredMaterials || [],

        productionLocation:
          task.productionLocation ||
          machine?.location ||
          '',

        additionalRequirements:
          task.additionalRequirements || '',

        machineName:
          machine?.name ||
          task.machineName ||
          'Machine information unavailable',

        machineManufacturer:
          machine?.manufacturer ||
          task.machineManufacturer ||
          '',

        machineModel:
          machine?.model ||
          task.machineModel ||
          '',

        machineCategory:
          machine?.category ||
          task.machineCategory ||
          '',

        seekerName:
          task.seekerName || 'Seeker',

        seekerCompanyName:
          task.seekerCompanyName || '',

        requiredDeadline:
          task.requiredDeadline ||
          task.scheduledCompletionDate ||
          task.suggestedCompletionDate ||
          '',

        productionCapacityPerHour:
          machine?.productionCapacityPerHour ||
          task.productionCapacityPerHour ||
          0,
      };
    });

    if (currentGeneration !== generation) return;

    tasks.sort(
      (first, second) =>
        (second.createdAt?.toMillis?.() || 0) -
        (first.createdAt?.toMillis?.() || 0)
    );

    onData(tasks, hydrationErrors);
  };

  const unsubscribeTasks = onSnapshot(
    taskQuery,
    (snapshot) => {
      taskItems = snapshot.docs.map((item) => ({
        id: item.id,
        ...item.data(),
      }));

      emitTasks().catch((error) => {
        onError(
          firestoreReadError(
            error,
            'hydrate',
            'orderTasks and machines',
            'Assigned provider task results'
          )
        );
      });
    },
    (error) => {
      onError(
        firestoreReadError(
          error,
          'listen',
          TASKS_COLLECTION,
          'providerUid == authenticated provider UID'
        )
      );
    }
  );

  return () => {
    generation += 1;
    unsubscribeTasks();
  };
}


// --------------------------------------------------
// SEEKER: PRODUCTION TASKS
// --------------------------------------------------

export function subscribeToSeekerProductionTasks(
  orderId,
  onData,
  onError
) {
  const seeker = auth.currentUser;

  if (!seeker) {
    throw new Error('Please log in to view production tasks.');
  }

  const filters = [
    where('seekerUid', '==', seeker.uid),
  ];

  if (orderId) {
    filters.push(where('orderId', '==', orderId));
  }

  const taskQuery = query(
    collection(db, TASKS_COLLECTION),
    ...filters
  );

  return onSnapshot(
    taskQuery,
    snapshot => {
      onData(
        snapshot.docs.map(item => ({
          id: item.id,
          ...item.data(),
        }))
      );
    },
    error => {
      onError(
        firestoreReadError(
          error,
          'listen',
          TASKS_COLLECTION,
          'seekerUid == authenticated seeker UID'
        )
      );
    }
  );
}

// --------------------------------------------------
// PROVIDER: TASK ACTIONS (CLIENT-SIDE FIRESTORE TRANSACTIONS)
// --------------------------------------------------

function requireAuthenticatedUser() {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please log in to update production tasks.');
  }
  return user;
}

function requireTaskId(taskId) {
  if (!taskId) {
    throw new Error('Production task ID is missing.');
  }
}

function requireTaskOwnership(task, uid) {
  if (task.providerUid !== uid) {
    throw new Error('Only the assigned provider can perform this action.');
  }
}


async function prepareReservationRelease(transaction, task) {
  if (!task.machineId || task.reservationReleased === true) {
    return null;
  }

  const reservationRef = doc(
    db,
    RESERVATIONS_COLLECTION,
    task.machineId
  );

  const reservationSnapshot = await transaction.get(reservationRef);

  if (!reservationSnapshot.exists()) {
    return null;
  }

  const reservation = reservationSnapshot.data() || {};

  const activeReservations = {
    ...(reservation.activeReservations || {}),
  };

  const entry = activeReservations[task.taskId];

  // Prefer the exact reservation record.
  // Fall back to the task's production capacity calculation.
  const reservedUnits = positiveNumber(
    entry?.reservedUnits ?? task.allocatedQuantity
  );

  const reservedHours = positiveNumber(
    entry?.reservedHours ??
    (
      positiveNumber(task.productionCapacityPerHour) > 0
        ? positiveNumber(task.allocatedQuantity) /
          positiveNumber(task.productionCapacityPerHour)
        : task.estimatedHours
    )
  );

  delete activeReservations[task.taskId];

  return {
    reservationRef,

    reservedUnits: Math.max(
      0,
      positiveNumber(reservation.reservedUnits) - reservedUnits
    ),

    reservedHours: Number(
      Math.max(
        0,
        positiveNumber(reservation.reservedHours) - reservedHours
      ).toFixed(8)
    ),

    activeReservations,
  };
}





export async function acknowledgeProductionTask(taskId) {
  try {
    const user = auth.currentUser;

    if (!user) {
      throw new Error('Please log in first.');
    }

    const taskRef = doc(db, TASKS_COLLECTION, taskId);
    const taskSnap = await getDoc(taskRef);

    if (!taskSnap.exists()) {
      throw new Error('Production task not found.');
    }

    const task = taskSnap.data();

    if (task.providerUid !== user.uid) {
      throw new Error('You are not authorized to accept this task.');
    }

    if (task.status !== 'assigned') {
      throw new Error('This task has already been processed.');
    }

    if (!task.seekerUid || !task.orderId || !task.machineId) {
      throw new Error('Required production task information is missing.');
    }

    const bookingId = `booking_${taskId}`;

    const bookingRef = doc(db, 'bookings', bookingId);

    const notificationRef = doc(collection(db, 'notifications'));

    // Use the price for this particular machine allocation.
    const bookingPrice = positiveNumber(
      task.taskTotalPrice ??
      (
        positiveNumber(task.unitPrice) *
        positiveNumber(task.allocatedQuantity)
      )
    );

    const deliveryDate =
      task.scheduledCompletionDate ||
      task.suggestedCompletionDate ||
      task.requiredDeadline ||
      '';

    const batch = writeBatch(db);

    // 1. Update production task.
    batch.update(taskRef, {
      status: 'accepted',
      acceptedAt: serverTimestamp(),
      bookingId,
      bookingStatus: 'confirmed',
      confirmedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      lastUpdatedAt: serverTimestamp(),
    });

    // 2. Create booking using the common booking format.
    batch.set(bookingRef, {
      bookingId,

      // Booking source.
      sourceType: 'production_order',

      // RFQ and quotation are not applicable.
      rfqId: '',
      quotationId: '',

      // Production order information.
      orderId: task.orderId,
      taskId,

      rfqTitle:
        task.productName ||
        task.title ||
        'Production Order',

      // User information.
      seekerUid: task.seekerUid,
      providerUid: user.uid,

      seekerName: task.seekerName || 'Seeker',
      seekerCompanyName: task.seekerCompanyName || '',

      // Machine information.
      machineId: task.machineId,
      machineName: task.machineName || '',

      // Pricing information.
      offeredPrice: bookingPrice,
      price: bookingPrice,
      unitPrice: positiveNumber(task.unitPrice),
      priceUnit: 'total',
      priceUnitDetails: '',

      // Production allocation.
      allocatedQuantity: positiveNumber(task.allocatedQuantity),
      taskTotalPrice: bookingPrice,

      // Delivery information.
      deliveryDate,
      deliveryDays: positiveNumber(task.scheduledWorkingDays),

      // Booking status.
      status: 'confirmed',

      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // 3. Notify the seeker.
    batch.set(notificationRef, {
      type: 'production_task_accepted',
      recipientUid: task.seekerUid,
      taskId,
      orderId: task.orderId,
      bookingId,
      title: 'Production request accepted',
      message:
        'Your production request has been accepted. A booking has been created.',
      link: '/seeker/production-orders',
      read: false,
      createdAt: serverTimestamp(),
    });

    // 4. Commit all changes together.
    await batch.commit();

    console.log('Production booking created successfully:', bookingId);

    return bookingId;

  } catch (error) {
    console.error('Accept production task failed:', error);
    throw error;
  }
}



export async function rejectProductionTask(taskId, rejectionReason = '') {
  requireTaskId(taskId);

  const provider = requireAuthenticatedUser();

  const reason = String(rejectionReason || '').trim();

  await runTransaction(db, async (transaction) => {
    const taskRef = doc(db, TASKS_COLLECTION, taskId);

    const taskSnapshot = await transaction.get(taskRef);

    if (!taskSnapshot.exists()) {
      throw new Error('Production task not found.');
    }

    const task = taskSnapshot.data();

    requireTaskOwnership(task, provider.uid);

    if (task.status !== 'assigned') {
      throw new Error('This task is no longer awaiting acceptance.');
    }

    if (!task.orderId || !task.seekerUid) {
      throw new Error('Production task information is incomplete.');
    }

    const orderRef = doc(db, ORDERS_COLLECTION, task.orderId);

    const orderSnapshot = await transaction.get(orderRef);

    if (!orderSnapshot.exists()) {
      throw new Error('Parent production order not found.');
    }

    const order = orderSnapshot.data();

    if (order.seekerUid !== task.seekerUid) {
      throw new Error('Production order ownership mismatch.');
    }

    if (!order.providerUids?.includes(provider.uid)) {
      throw new Error('You are not assigned to this production order.');
    }

    if (order.status !== 'pending_provider_acceptance') {
      throw new Error('This production order is no longer awaiting acceptance.');
    }

    // Release this task's machine reservation.
    // This reads the reservation before any transaction writes.
    const reservationRelease = await prepareReservationRelease(
      transaction,
      task
    );

    const previousAcceptance = order.providerAcceptance || {};

    const required = Number(
      previousAcceptance.required || order.providerUids.length
    );

    const accepted = Number(previousAcceptance.accepted || 0);
    const rejected = Number(previousAcceptance.rejected || 0) + 1;

    const notResponded = Math.max(
      0,
      required - accepted - rejected
    );

    const now = serverTimestamp();

    // Reject the provider's task.
    transaction.update(taskRef, {
      status: 'rejected',
      rejectionReason: reason,
      rejectedAt: now,
      reservationReleased: true,
      updatedAt: now,
      lastUpdatedAt: now,
    });

    // Release reserved machine capacity.
    if (reservationRelease) {
      transaction.update(
        reservationRelease.reservationRef,
        {
          reservedUnits: reservationRelease.reservedUnits,
          reservedHours: reservationRelease.reservedHours,
          activeReservations: reservationRelease.activeReservations,
          updatedAt: now,
        }
      );
    }

    // Mark the parent order for attention.
    transaction.update(orderRef, {
      status: 'rejected_attention_required',
      rejectionTaskId: taskId,
      providerAcceptance: {
        required,
        accepted,
        rejected,
        notResponded,
      },
      updatedAt: now,
    });

    // Notify the seeker.
    const notificationId = `production_task_rejected_${taskId}`;

    const notificationRef = doc(
      db,
      'notifications',
      notificationId
    );

    transaction.set(notificationRef, {
      recipientUid: task.seekerUid,
      type: 'production_task_rejected',
      title: 'Production request rejected',
      message: reason
        ? `${task.machineName || 'Assigned machine'} provider rejected your production task. Reason: ${reason}`
        : `${task.machineName || 'Assigned machine'} provider rejected your production task.`,
      taskId,
      orderId: task.orderId,
      link: '/seeker/production-orders',
      read: false,
      createdAt: now,
    });
  });

  return {
    success: true,
    message: 'Task rejected, machine capacity released and seeker notified.',
  };
}



export async function startProductionTask(taskId) {
  requireTaskId(taskId);

  const provider = requireAuthenticatedUser();

  await runTransaction(db, async (transaction) => {
    const taskRef = doc(db, TASKS_COLLECTION, taskId);

    const taskSnapshot = await transaction.get(taskRef);

    if (!taskSnapshot.exists()) {
      throw new Error('Production task not found.');
    }

    const task = taskSnapshot.data();

    requireTaskOwnership(task, provider.uid);

    if (task.status !== 'accepted') {
      throw new Error(
        'Accept this production task before starting.'
      );
    }

    if (!task.orderId) {
      throw new Error('Production order ID is missing.');
    }

    // Verify this provider's individual booking.
    const bookingId = task.bookingId || `booking_${taskId}`;

    const bookingRef = doc(db, 'bookings', bookingId);

    const bookingSnapshot = await transaction.get(bookingRef);

    if (!bookingSnapshot.exists()) {
      throw new Error(
        'Your booking has not been created yet.'
      );
    }

    const booking = bookingSnapshot.data();

    if (
      booking.taskId !== taskId ||
      booking.providerUid !== provider.uid ||
      booking.seekerUid !== task.seekerUid
    ) {
      throw new Error(
        'Booking ownership or task information does not match.'
      );
    }

    if (
      booking.status !== 'confirmed' ||
      task.bookingStatus !== 'confirmed'
    ) {
      throw new Error(
        'Your individual booking is not confirmed yet.'
      );
    }

    // Do not check other providers or parent order acceptance.
    const allocatedQuantity = positiveNumber(
      task.allocatedQuantity
    );

    const completedQuantity = positiveNumber(
      task.completedQuantity
    );

    const now = serverTimestamp();

    transaction.update(taskRef, {
      status: 'in_progress',
      productionStartDate: now,
      completedQuantity,
      remainingQuantity: Math.max(
        0,
        allocatedQuantity - completedQuantity
      ),
      progressPercentage: allocatedQuantity
        ? Number(
            (
              (completedQuantity / allocatedQuantity) * 100
            ).toFixed(2)
          )
        : 0,
      updatedAt: now,
      lastUpdatedAt: now,
    });
  });

  return {
    success: true,
    message: 'Production started successfully.',
  };
}



export async function updateProductionTaskProgress(taskId, completedQuantity) {
  requireTaskId(taskId);

  const provider = requireAuthenticatedUser();
  const numericQuantity = Number(completedQuantity);

  if (!Number.isInteger(numericQuantity) || numericQuantity < 0) {
    throw new Error('Completed quantity must be a non-negative integer.');
  }

  const notificationRef = doc(collection(db, 'notifications'));

  await runTransaction(db, async (transaction) => {
    const taskRef = doc(db, TASKS_COLLECTION, taskId);
    const taskSnapshot = await transaction.get(taskRef);

    if (!taskSnapshot.exists()) {
      throw new Error('Production task not found.');
    }

    const task = taskSnapshot.data();

    requireTaskOwnership(task, provider.uid);

    if (task.status !== 'in_progress') {
      throw new Error('Production must be started before updating progress.');
    }

    const allocatedQuantity = positiveNumber(task.allocatedQuantity);

    if (numericQuantity > allocatedQuantity) {
      throw new Error('Completed quantity cannot exceed allocated quantity.');
    }

    const previousCompleted = positiveNumber(task.completedQuantity);

    if (numericQuantity < previousCompleted) {
      throw new Error('Completed quantity cannot decrease.');
    }

    if (numericQuantity === previousCompleted) {
      throw new Error('Enter a new completed quantity.');
    }

    const remainingQuantity = allocatedQuantity - numericQuantity;

    const progressPercentage = allocatedQuantity
      ? Number(((numericQuantity / allocatedQuantity) * 100).toFixed(2))
      : 0;

    const now = serverTimestamp();

    transaction.update(taskRef, {
      completedQuantity: numericQuantity,
      remainingQuantity,
      progressPercentage,
      lastUpdatedAt: now,
      updatedAt: now,
    });

    // Notify the seeker.
    transaction.set(notificationRef, {
      recipientUid: task.seekerUid,
      type: 'production_progress_updated',
      title: 'Production progress updated',
      message: `${task.machineName || 'Provider'} has updated production progress to ${progressPercentage}%. Completed ${numericQuantity} of ${allocatedQuantity} units.`,
      taskId,
      orderId: task.orderId,
      link: '/seeker/production-orders',
      read: false,
      createdAt: now,
    });
  });

  return {
    success: true,
    message: 'Production progress updated successfully.',
  };
}







export async function completeProductionTask(taskId) {
  requireTaskId(taskId);

  const provider = requireAuthenticatedUser();

  // Create notification reference before the transaction.
  const notificationRef = doc(collection(db, 'notifications'));

  await runTransaction(db, async (transaction) => {
    const taskRef = doc(db, TASKS_COLLECTION, taskId);

    const taskSnapshot = await transaction.get(taskRef);

    if (!taskSnapshot.exists()) {
      throw new Error('Production task not found.');
    }

    const task = taskSnapshot.data();

    requireTaskOwnership(task, provider.uid);

    if (task.status !== 'in_progress') {
      throw new Error('This task is not currently in progress.');
    }

    const allocatedQuantity = positiveNumber(task.allocatedQuantity);

    if (positiveNumber(task.completedQuantity) !== allocatedQuantity) {
      throw new Error(
        'Record the full allocated quantity before completing the task.'
      );
    }

    if (!task.orderId) {
      throw new Error('The production task has no parent order ID.');
    }

    // Get parent production order.
    const orderRef = doc(db, ORDERS_COLLECTION, task.orderId);

    const orderSnapshot = await transaction.get(orderRef);

    if (!orderSnapshot.exists()) {
      throw new Error('Parent production order not found.');
    }

    const order = orderSnapshot.data();

    const seekerUid = task.seekerUid || order.seekerUid;

    if (!seekerUid) {
      throw new Error('Seeker information is missing.');
    }

    // Get all tasks belonging to this production order.
    const taskQuery = query(
      collection(db, TASKS_COLLECTION),
      where('orderId', '==', task.orderId)
    );

    const taskSnapshots = await transaction.get(taskQuery);

    if (taskSnapshots.empty) {
      throw new Error('No production tasks were found for this order.');
    }

    // Release machine reservation.
    const reservationRelease = await prepareReservationRelease(
      transaction,
      task
    );

    let totalAllocated = 0;
    let totalCompleted = 0;
    let allCompleted = true;

    for (const snapshot of taskSnapshots.docs) {
      const current =
        snapshot.id === taskId
          ? {
              ...snapshot.data(),
              status: 'completed',
              completedQuantity: allocatedQuantity,
            }
          : snapshot.data();

      totalAllocated += positiveNumber(current.allocatedQuantity);
      totalCompleted += positiveNumber(current.completedQuantity);

      if (current.status !== 'completed') {
        allCompleted = false;
      }
    }

    const progress = totalAllocated
      ? Number(((totalCompleted / totalAllocated) * 100).toFixed(2))
      : 0;

    const now = serverTimestamp();

    // 1. Update production task.
    transaction.update(taskRef, {
      status: 'completed',
      completedQuantity: allocatedQuantity,
      remainingQuantity: 0,
      progressPercentage: 100,
      completedAt: now,
      lastUpdatedAt: now,
      reservationReleased: true,
      updatedAt: now,
    });

    // 2. Release machine capacity.
    if (reservationRelease) {
      transaction.update(reservationRelease.reservationRef, {
        reservedUnits: reservationRelease.reservedUnits,
        reservedHours: reservationRelease.reservedHours,
        activeReservations: reservationRelease.activeReservations,
        updatedAt: now,
      });
    }

    // 3. Update parent production order.
    transaction.update(orderRef, {
      completedQuantity: totalCompleted,
      overallProgressPercentage: progress,
      status: allCompleted ? 'completed' : 'in_progress',
      updatedAt: now,
      ...(allCompleted ? { completedAt: now } : {}),
    });

    // 4. Notify seeker about completion.
    transaction.set(notificationRef, {
      type: allCompleted
        ? 'production_order_completed'
        : 'production_task_completed',

      recipientUid: seekerUid,

      taskId: taskId,
      orderId: task.orderId,

      title: allCompleted
        ? 'Production order completed!'
        : 'Production task completed!',

      message: allCompleted
        ? `Your production order for ${task.productName || 'your product'} has been fully completed by the providers.`
        : `A production task for ${task.productName || 'your product'} has been completed. Other tasks may still be in progress.`,

      link: '/seeker/production-orders',

      read: false,
      createdAt: now,
    });
  });

  return {
    success: true,
    message: 'Production task completed and seeker notified successfully.',
  };
}





// --------------------------------------------------
// SEEKER: BOOKING SUBSCRIPTION
// --------------------------------------------------

export function subscribeToSeekerBookings(onData, onError) {
  const seeker = auth.currentUser;

  if (!seeker) {
    throw new Error('Please log in to view your bookings.');
  }

  const bookingQuery = query(
    collection(db, 'bookings'),
    where('seekerUid', '==', seeker.uid)
  );

  return onSnapshot(
    bookingQuery,
    snapshot => {
      const bookings = snapshot.docs.map(item => ({
        id: item.id,
        ...item.data(),
      }));

      bookings.sort(
        (a, b) =>
          (b.createdAt?.toMillis?.() || 0) -
          (a.createdAt?.toMillis?.() || 0)
      );

      onData(bookings);
    },
    error => {
      onError(
        firestoreReadError(
          error,
          'listen',
          'bookings',
          'seekerUid == authenticated seeker UID'
        )
      );
    }
  );
}

// --------------------------------------------------
// PROVIDER: BOOKING SUBSCRIPTION
// --------------------------------------------------

export function subscribeToProviderBookings(onData, onError) {
  const provider = auth.currentUser;

  if (!provider) {
    throw new Error('Please log in to view your bookings.');
  }

  const bookingQuery = query(
    collection(db, 'bookings'),
    where('providerUid', '==', provider.uid)
  );

  return onSnapshot(
    bookingQuery,
    snapshot => {
      const bookings = snapshot.docs.map(item => ({
        id: item.id,
        ...item.data(),
      }));

      bookings.sort(
        (a, b) =>
          (b.createdAt?.toMillis?.() || 0) -
          (a.createdAt?.toMillis?.() || 0)
      );

      onData(bookings);
    },
    error => {
      onError(
        firestoreReadError(
          error,
          'listen',
          'bookings',
          'providerUid == authenticated provider UID'
        )
      );
    }
  );
}