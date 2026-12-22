const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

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

export function normalizeWorkingDays(schedule) {
  if (!Array.isArray(schedule)) return [];
  const aliases = {
    sunday: 'Sun',
    sun: 'Sun',
    monday: 'Mon',
    mon: 'Mon',
    tuesday: 'Tue',
    tue: 'Tue',
    tues: 'Tue',
    wednesday: 'Wed',
    wed: 'Wed',
    thursday: 'Thu',
    thu: 'Thu',
    thurs: 'Thu',
    friday: 'Fri',
    fri: 'Fri',
    saturday: 'Sat',
    sat: 'Sat',
  };

  return [...new Set(schedule.map((day) => aliases[String(day).trim().toLowerCase()])
    .filter(Boolean))];
}

function parseDate(dateString) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateString || ''))) return null;
  const date = new Date(`${dateString}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== dateString) return null;
  return date;
}

function formatDate(date) {
  return date.toISOString().slice(0, 10);
}

export function isWorkingDay(date, workingDays) {
  return workingDays.includes(DAY_NAMES[date.getUTCDay()]);
}

export function calculateTaskSchedule({
  machine,
  allocatedQuantity,
  deadline,
  today,
  reservedHours = 0,
}) {
  const throughput = positiveNumber(machine?.productionCapacityPerHour);
  const totalHours = positiveNumber(machine?.hours);
  const workingDays = normalizeWorkingDays(machine?.schedule);
  const startDate = parseDate(today || localDateString());
  const deadlineDate = parseDate(deadline);
  const quantity = positiveNumber(allocatedQuantity);

  if (!quantity) {
    return {
      scheduledStartDate: null,
      scheduledCompletionDate: null,
      scheduledWorkingDays: [],
      scheduledHours: [],
      scheduledWorkingHours: 0,
      estimatedProductionHours: 0,
      schedulingStatus: 'Cannot schedule',
      schedulingReason: 'Allocated quantity is missing or invalid.',
      deadlineFeasible: false,
      scheduleGeneratedAt: null,
    };
  }
  if (!throughput) {
    return {
      scheduledStartDate: null,
      scheduledCompletionDate: null,
      scheduledWorkingDays: [],
      scheduledHours: [],
      scheduledWorkingHours: 0,
      estimatedProductionHours: Number((quantity / 1).toFixed(2)),
      schedulingStatus: 'Cannot schedule',
      schedulingReason: 'Production Units per Hour are missing; throughput cannot be calculated.',
      deadlineFeasible: false,
      scheduleGeneratedAt: null,
    };
  }
  if (!totalHours) {
    return {
      scheduledStartDate: null,
      scheduledCompletionDate: null,
      scheduledWorkingDays: [],
      scheduledHours: [],
      scheduledWorkingHours: 0,
      estimatedProductionHours: Number((quantity / throughput).toFixed(2)),
      schedulingStatus: 'Cannot schedule',
      schedulingReason: 'Available working hours are missing or invalid.',
      deadlineFeasible: false,
      scheduleGeneratedAt: null,
    };
  }
  if (!workingDays.length) {
    return {
      scheduledStartDate: null,
      scheduledCompletionDate: null,
      scheduledWorkingDays: [],
      scheduledHours: [],
      scheduledWorkingHours: 0,
      estimatedProductionHours: Number((quantity / throughput).toFixed(2)),
      schedulingStatus: 'Cannot schedule',
      schedulingReason: 'The machine working schedule is missing.',
      deadlineFeasible: false,
      scheduleGeneratedAt: null,
    };
  }
  if (!startDate || !deadlineDate || deadlineDate < startDate) {
    return {
      scheduledStartDate: null,
      scheduledCompletionDate: null,
      scheduledWorkingDays: [],
      scheduledHours: [],
      scheduledWorkingHours: 0,
      estimatedProductionHours: Number((quantity / throughput).toFixed(2)),
      schedulingStatus: 'Cannot schedule',
      schedulingReason: 'The start date or completion deadline is invalid.',
      deadlineFeasible: false,
      scheduleGeneratedAt: null,
    };
  }

  const exactEstimatedHours = quantity / throughput;
  const estimatedHours = Math.ceil(
    (exactEstimatedHours - 1e-10) * 100
  ) / 100;
  const availableHours = Math.max(0, totalHours - positiveNumber(reservedHours));
  if (availableHours <= 0) {
    return {
      scheduledStartDate: null,
      scheduledCompletionDate: null,
      scheduledWorkingDays: [],
      scheduledHours: [],
      scheduledWorkingHours: 0,
      estimatedProductionHours: Number(estimatedHours.toFixed(2)),
      schedulingStatus: 'Cannot schedule',
      schedulingReason: 'No unreserved working hours remain on this machine.',
      deadlineFeasible: false,
      scheduleGeneratedAt: null,
    };
  }

  const horizonDates = [];
  for (const cursor = new Date(startDate); cursor <= deadlineDate;) {
    if (isWorkingDay(cursor, workingDays)) horizonDates.push(formatDate(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  if (!horizonDates.length) {
    return {
      scheduledStartDate: null,
      scheduledCompletionDate: null,
      scheduledWorkingDays: [],
      scheduledHours: [],
      scheduledWorkingHours: 0,
      estimatedProductionHours: Number(estimatedHours.toFixed(2)),
      schedulingStatus: 'Cannot schedule',
      schedulingReason: 'No machine working days occur before the deadline.',
      deadlineFeasible: false,
      scheduleGeneratedAt: null,
    };
  }

  const totalCapacityHundredths = Math.ceil(
    (availableHours - 1e-8) * 100
  );
  let remainingHundredths = Math.ceil(
    (exactEstimatedHours - 1e-10) * 100
  );
  const requiredHundredths = remainingHundredths;
  const scheduledHours = [];
  let unusedCapacityHundredths = totalCapacityHundredths;

  for (const date of horizonDates) {
    if (remainingHundredths <= 0) break;

    const remainingDays =
      horizonDates.length -
      horizonDates.indexOf(date);
    const dailyCapacityHundredths = remainingDays > 0
      ? Math.max(
          0,
          Math.ceil(unusedCapacityHundredths / remainingDays)
        )
      : 0;
    const sessionHundredths = Math.min(
      remainingHundredths,
      dailyCapacityHundredths
    );

    if (sessionHundredths > 0) {
      scheduledHours.push({
        date,
        hours: sessionHundredths / 100,
      });
      remainingHundredths -= sessionHundredths;
      unusedCapacityHundredths -= sessionHundredths;
    }
  }

  const scheduledHundredths = scheduledHours.reduce(
    (sum, session) => sum + Math.round(session.hours * 100),
    0
  );
  const remainingAvailableHundredths =
    totalCapacityHundredths - scheduledHundredths;
  const feasible =
    scheduledHundredths >= requiredHundredths &&
    remainingAvailableHundredths >= 0 &&
    scheduledHundredths <= totalCapacityHundredths;
  const scheduledWorkingDays = [...new Set(scheduledHours.map((session) => {
    const date = parseDate(session.date);
    return DAY_NAMES[date.getUTCDay()];
  }))];
  const scheduledStartDate = scheduledHours[0]?.date || null;
  const scheduledCompletionDate = scheduledHours.at(-1)?.date || null;
  const scheduledWorkingHours = scheduledHours.reduce((sum, session) => sum + session.hours, 0);

  return {
    scheduledStartDate,
    scheduledCompletionDate,
    scheduledWorkingDays,
    scheduledHours,
    scheduledWorkingHours: Number(scheduledWorkingHours.toFixed(2)),
    estimatedProductionHours: Number(estimatedHours.toFixed(2)),
    schedulingStatus: feasible ? 'Deadline feasible' : 'Deadline infeasible',
    schedulingReason: feasible
      ? `Production fits within ${scheduledWorkingHours.toFixed(2)} scheduled working hours across the machine schedule${totalCapacityHundredths > scheduledHundredths ? ' with remaining capacity excluded.' : '.'}`
      : `The machine cannot complete ${quantity} units within the remaining working hours before ${deadline}.`,
    deadlineFeasible: feasible,
    scheduleGeneratedAt: null,
  };
}
