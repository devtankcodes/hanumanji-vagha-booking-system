import { getBookings } from '../config/state.js';
import { formatDate, getNextAvailableFriday } from '../services/service.js';

let calendar = null;
let view;

function truncateName(name, maxLen = 16) {
  return name.length > maxLen ? `${name.slice(0, maxLen).trim()}…` : name;
}

function calendarView() {
  const confirmed = getBookings().filter((booking) => booking.status === 'confirmed');

  const confirmedEvents = confirmed.map((booking) => ({
    title: truncateName(booking.name),
    start: booking.date,
    backgroundColor: booking.dayType === 'Friday' ? '#fef3c7' : '#dbeafe',
    borderColor: booking.dayType === 'Friday' ? '#fef3c7' : '#dbeafe',
    textColor: booking.dayType === 'Friday' ? '#166534' : '#1e40af',
    extendedProps: {
      fullName: booking.name,
    },
  }));

  // Highlight confirmed dates in green.
  const confirmedDates = new Set(confirmed.map((booking) => booking.date));

  const confirmedHighlights = [...confirmedDates].map((date) => ({
    start: date,
    display: 'background',
    color: '#bbf7d0',
  }));

  // Highlight next available Friday in amber.
  const nextFriday = getNextAvailableFriday();

  const highlightEvent = nextFriday
    ? [
        {
          start: nextFriday,
          display: 'background',
          color: '#fde68a',
        },
      ]
    : [];

  return {
    events: [...confirmedEvents, ...confirmedHighlights, ...highlightEvent],
    // Do the booking scan once for this view, never once per day cell.
    dayCellClassNames(info) {
      const date = formatDate(info.date);
      const classes = [];
      if (confirmedDates.has(date)) classes.push('confirmed-date-cell');
      if (date === nextFriday) classes.push('next-friday-cell');
      return classes;
    },
  };
}

export function initCalendar() {
  const el = document.getElementById('calendar');

  if (!el || typeof FullCalendar === 'undefined') return;

  view = calendarView();
  calendar = new FullCalendar.Calendar(el, {
    initialView: 'dayGridMonth',
    selectable: false,
    fixedWeekCount: false,

    headerToolbar: {
      left: 'prev',
      center: 'title',
      right: 'next',
    },

    height: 'auto',
    dayMaxEventRows: 2,
    events(_info, success) {
      success(view.events);
    },
    dayCellClassNames: view.dayCellClassNames,

    eventDidMount: (info) => {
      const fullName = info.event.extendedProps.fullName;

      if (fullName) {
        info.el.title = fullName;
      }
    },
  });
  calendar.render();
}

export function refreshCalendar() {
  if (!calendar) return;

  view = calendarView();
  calendar.batchRendering(() => {
    calendar.setOption('dayCellClassNames', view.dayCellClassNames);
    calendar.refetchEvents();
  });
}
