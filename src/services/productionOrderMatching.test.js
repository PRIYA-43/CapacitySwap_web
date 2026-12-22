
import { calculateTaskSchedule } from './productionOrderScheduling.js';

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

function normalizedText(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function normalizeMaterial(value) {
  return normalizedText(value).replace(/[^a-z0-9]/g, '');
}

// Category must match exactly after case and whitespace normalization.
function matchesCategory(machine, category) {
  return (
    normalizedText(machine.category) === normalizedText(category) &&
    normalizedText(category) !== ''
  );
}

// Every required material must exist as an exact supported material.
function hasMaterialCompatibility(machine, requiredMaterials) {
  if (!requiredMaterials.length) return true;

  const machineMaterials = normalizeMaterials(machine.materials)
    .map(normalizeMaterial)
    .filter(Boolean);

  if (!machineMaterials.length) return false;

  return requiredMaterials.every(required => {
    const requested = normalizeMaterial(required);

    return (
      requested.length > 0 &&
      machineMaterials.includes(requested)
    );
  });
}

function machineStatusRejection(machine) {
  if (machine.status == null || normalizedText(machine.status) === 'active') {
    return '';
  }
  return `Machine account status is "${machine.status}".`;
}

function availabilityRejection(machine) {
  const status = normalizedText(machine.availabilityStatus);
  const availability = normalizedText(machine.availability);

  if (status !== 'available') {
    return `Machine availability status is "${machine.availabilityStatus || 'Missing'}".`;
  }

  if (availability !== 'available') {
    return `Machine availability is "${machine.availability || 'Missing'}".`;
  }

  return '';
}

function isValidFutureDeadline(deadline, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(deadline)) return false;

  const parsed = new Date(`${deadline}T00:00:00.000Z`);

  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === deadline &&
    deadline >= today
  );
}

function locationScore(machineLocation, requestedLocation) {
  const machine = normalizedText(machineLocation);
  const requested = normalizedText(requestedLocation);

  if (!machine || !requested) return 0;
  if (machine === requested) return 30;

  const machineParts = machine.split(/[,\s]+/).filter(Boolean);
  const requestedParts = requested.split(/[,\s]+/).filter(Boolean);

  return machineParts.some(part => requestedParts.includes(part))
    ? 18
    : 0;
}

function locationReason(machineLocation, requestedLocation, score) {
  if (!machineLocation || !requestedLocation) {
    return 'Location comparison unavailable.';
  }

  if (score === 30) return 'Location matches exactly.';
  if (score === 18) return 'Location shares a city or region.';

  return 'Location differs; machine remains eligible but is ranked lower.';
}

export function getAllocatableMatches(matches) {
  return (Array.isArray(matches) ? matches : []).filter(evaluation =>
    evaluation &&
    evaluation.eligible &&
    !evaluation.capacityUnknown &&
    Number.isFinite(evaluation.availableCapacity) &&
    evaluation.availableCapacity > 0
  );
}

export function calculateAllocation(order, machines, options = {}) {
  const totalQuantity = positiveNumber(order.totalQuantity);
  const today = options.today || localDateString();
  const deadline = String(order.deadline || '');

  const requiredMaterials = normalizeMaterials(order.requiredMaterials);

  const orderIssues = [];

  if (!totalQuantity) {
    orderIssues.push('Enter a production quantity greater than zero.');
  } else if (!Number.isInteger(totalQuantity)) {
    orderIssues.push('Production quantity must be a whole number.');
  }

  if (!normalizedText(order.machineCategory)) {
    orderIssues.push('Production machine category is missing.');
  }

  if (!isValidFutureDeadline(deadline, today)) {
    orderIssues.push(
      'The completion deadline must be a valid date today or later.'
    );
  }

  const validOrder = orderIssues.length === 0;

  const machineEvaluations = (
    Array.isArray(machines) ? machines : []
  ).map(machine => {
    const rejectionReasons = [];

    if (!machine.id) {
      rejectionReasons.push('Machine document ID is missing.');
    }

    if (!machine.ownerUid) {
      rejectionReasons.push('Machine listing has no ownerUid.');
    }

    if (
      machine.ownerUid &&
      machine.ownerUid === options.seekerUid
    ) {
      rejectionReasons.push('This is your own machine.');
    }

    if (!matchesCategory(machine, order.machineCategory)) {
      rejectionReasons.push(
        `Category "${machine.category || 'Missing'}" does not exactly match "${order.machineCategory}".`
      );
    }

    const statusIssue = machineStatusRejection(machine);
    if (statusIssue) rejectionReasons.push(statusIssue);

    const availabilityIssue = availabilityRejection(machine);

    if (availabilityIssue) {
      rejectionReasons.push(availabilityIssue);
    }

    if (
      !hasMaterialCompatibility(machine, requiredMaterials)
    ) {
      const supported = normalizeMaterials(machine.materials);

      rejectionReasons.push(
        supported.length
          ? `Machine does not support every required material. Required: ${requiredMaterials.join(', ')}. Supported: ${supported.join(', ')}.`
          : 'Machine has no supported materials.'
      );
    }

    if (!machine.location) {
      rejectionReasons.push('Machine location is missing.');
    }

    const throughput = positiveNumber(
      machine.productionCapacityPerHour
    );

    const workingHours = positiveNumber(machine.hours);

    const reservation = options.reservations?.[machine.id] || {};

    const reservedUnits = positiveNumber(reservation.reservedUnits);
    const reservedHours = positiveNumber(reservation.reservedHours);

    const capacityKnown = Boolean(throughput && workingHours);

    let totalCapacity = null;
    let remainingHours = null;
    let remainingByHours = null;
    let remainingByUnits = null;
    let availableUnits = 0;

    if (!throughput) {
      rejectionReasons.push(
        'Production capacity is unknown. Provider must set production units per hour.'
      );
    } else if (!workingHours) {
      rejectionReasons.push(
        'Available working hours are missing or invalid.'
      );
    } else {
      totalCapacity = Math.floor(throughput * workingHours);

      remainingHours = Math.max(
        0,
        workingHours - reservedHours
      );

      remainingByHours = Math.floor(
        throughput * remainingHours + 1e-8
      );

      remainingByUnits = Math.max(
        0,
        totalCapacity - reservedUnits
      );

      availableUnits = Math.min(
        remainingByHours,
        remainingByUnits
      );

      if (availableUnits <= 0) {
        rejectionReasons.push(
          'No unreserved production capacity remains.'
        );
      }
    }

    const schedule = Array.isArray(machine.schedule)
      ? machine.schedule
      : [];

    if (!schedule.length) {
      rejectionReasons.push(
        'Machine working schedule is missing.'
      );
    }

    const taskSchedule =
      availableUnits > 0 && schedule.length
        ? calculateTaskSchedule({
            machine,
            allocatedQuantity: Math.min(
              totalQuantity,
              availableUnits
            ),
            deadline,
            today,
            reservedHours,
          })
        : null;

    if (taskSchedule?.deadlineFeasible === false) {
      rejectionReasons.push(
        taskSchedule.schedulingReason ||
        'No feasible production schedule exists before the deadline.'
      );
    }

    if (!validOrder) {
      rejectionReasons.push(...orderIssues);
    }

    const location = locationScore(
      machine.location,
      order.location
    );

    // Missing location and unknown capacity are informational.
    // Approval, category, availability and materials are blocking.
    const blockingReasons = rejectionReasons.filter(reason =>
      !reason.startsWith('Production capacity is unknown.') &&
      !reason.startsWith('Machine location is missing.')
    );

    const capacityUnknown = !capacityKnown;

    const eligible =
      validOrder &&
      blockingReasons.length === 0;

    const matchingReason = eligible
      ? [
          `Category matches: ${machine.category}.`,
          `Machine status: ${machine.status || 'active'}.`,
          `Required materials supported: ${requiredMaterials.join(', ')}.`,
          `Availability: ${machine.availabilityStatus}.`,
          capacityUnknown
            ? 'Production capacity is unknown.'
            : `${availableUnits} units of unreserved capacity.`,
          locationReason(machine.location, order.location, location),
        ].join(' ')
      : rejectionReasons.join(' ');

    return {
      machine,
      eligible,
      capacityUnknown,
      availableCapacity: capacityKnown ? availableUnits : null,
      totalCapacity,
      reservedUnits,
      reservedHours,
      remainingHours,
      remainingCapacityByHours: remainingByHours,
      remainingCapacityByUnits: remainingByUnits,
      availableUnits,
      locationScore: location,
      matchingReason,
      rejectionReasons,
      score:
        (availableUnits ? 25 : 0) +
        location +
        (requiredMaterials.length ? 20 : 5),
    };
  });

  const matches = machineEvaluations
    .filter(evaluation => evaluation.eligible)
    .sort((first, second) =>
      second.score - first.score ||
      second.availableUnits - first.availableUnits
    );

  let remaining = totalQuantity;

  const tasks = [];

  for (const match of matches) {
    if (remaining <= 0) break;
    if (match.availableUnits <= 0) continue;

    const allocatedQuantity = Math.min(
      remaining,
      match.availableUnits
    );

    const throughput = positiveNumber(
      match.machine.productionCapacityPerHour
    );

    const estimatedHours = allocatedQuantity / throughput;

    const reservation =
      options.reservations?.[match.machine.id] || {};

    const schedule = calculateTaskSchedule({
      machine: match.machine,
      allocatedQuantity,
      deadline,
      today,
      reservedHours: reservation.reservedHours,
    });

    if (!schedule.deadlineFeasible) continue;

    tasks.push({
      machineId: match.machine.id,
      machineName: match.machine.name || 'Machine',
      machineCategory: match.machine.category || '',
      providerUid: match.machine.ownerUid,
      providerName: match.machine.providerName || 'Provider',
      providerCompanyName: match.machine.providerCompanyName || '',
      location: match.machine.location || '',
      availabilityStatus: match.machine.availabilityStatus,
      availableCapacity: match.availableUnits,
      allocatedQuantity,
      productionCapacityPerHour: throughput,
      estimatedHours: Number(estimatedHours.toFixed(2)),
      suggestedStartDate: schedule.scheduledStartDate || today,
      suggestedCompletionDate:
        schedule.scheduledCompletionDate || deadline,
      scheduledStartDate: schedule.scheduledStartDate,
      scheduledCompletionDate: schedule.scheduledCompletionDate,
      scheduledWorkingDays: schedule.scheduledWorkingDays,
      scheduledHours: schedule.scheduledHours,
      scheduledWorkingHours: schedule.scheduledWorkingHours,
      estimatedProductionHours: schedule.estimatedProductionHours,
      schedulingStatus: schedule.schedulingStatus,
      schedulingReason: schedule.schedulingReason,
      deadlineFeasible: schedule.deadlineFeasible,
      scheduleGeneratedAt: schedule.scheduleGeneratedAt,
      matchingReason: match.matchingReason,
      score: match.score,
    });

    remaining -= allocatedQuantity;
  }

  const totalEstimatedHours = tasks.reduce(
    (sum, task) =>
      sum + positiveNumber(task.estimatedProductionHours),
    0
  );

  const completionDates = tasks
    .map(task => task.scheduledCompletionDate)
    .filter(Boolean)
    .sort();

  return {
    originalQuantity: totalQuantity,
    allocatedQuantity: totalQuantity - remaining,
    remainingQuantity: remaining,
    tasks,
    matches,
    machineEvaluations,
    orderIssues,
    validOrder,

    scheduleSummary: {
      totalProductionQuantity: totalQuantity,
      totalAllocatedQuantity: totalQuantity - remaining,
      numberOfProviders: new Set(
        tasks.map(task => task.providerUid)
      ).size,
      numberOfTasks: tasks.length,
      totalEstimatedProductionHours: Number(
        totalEstimatedHours.toFixed(2)
      ),
      expectedCompletionDate:
        completionDates.at(-1) || null,
      deadlineFeasible:
        tasks.length > 0 &&
        totalQuantity === totalQuantity - remaining &&
        tasks.every(task => task.deadlineFeasible),
    },
  };
}
