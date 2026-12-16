(() => {
  "use strict";

  const LETTERS = "CDEFGAB";
  const SCALE = [0, 2, 4, 5, 7, 9, 11];
  const SATB = ["S", "A", "T", "B"];
  const STAFF_TOP = { treble: 5 * 7 + 3, bass: 3 * 7 + 5 };

  // A summed-area table keeps repeated staff and notehead measurements inexpensive.
  function readInk(canvas) {
    const { width, height } = canvas;
    const context = canvas.getContext("2d");
    const pixels = context.getImageData(0, 0, width, height).data;
    const ink = new Uint8Array(width * height);
    const stride = width + 1;
    const sums = new Uint32Array(stride * (height + 1));
    for (let y = 0; y < height; y++) {
      let row = 0;
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const index = i * 4;
        ink[i] = 255 - Math.round((299 * pixels[index] + 587 * pixels[index + 1] + 114 * pixels[index + 2]) / 1000);
        row += ink[i];
        const target = (y + 1) * stride + x + 1;
        sums[target] = sums[target - stride] + row;
      }
    }
    return {
      width, height,
      at: (x, y) => ink[y * width + x],
      sum: (x0, y0, x1, y1) => sums[y1 * stride + x1] - sums[y0 * stride + x1]
        - sums[y1 * stride + x0] + sums[y0 * stride + x0]
    };
  }

  function peaks(values, minimum, distance) {
    const candidates = [];
    for (let index = 1; index < values.length - 1; index++) {
      if (values[index] < minimum || values[index] <= values[index - 1]) continue;
      let right = index;
      while (right + 1 < values.length && values[right + 1] === values[index]) right++;
      if (right + 1 < values.length && values[right] > values[right + 1]) {
        candidates.push(Math.floor((index + right) / 2));
      }
      index = right;
    }
    const chosen = [];
    for (const index of candidates.sort((a, b) => values[b] - values[a] || b - a)) {
      if (chosen.every(other => Math.abs(index - other) >= distance)) chosen.push(index);
    }
    return chosen.sort((a, b) => a - b);
  }

  function findStaves(ink) {
    const left = Math.floor(ink.width * .28);
    const right = Math.floor(ink.width * .92);
    const span = (right - left) * 255;
    const profile = Array.from({ length: ink.height }, (_, y) => ink.sum(left, y, right, y + 1) / span);
    const lines = peaks(profile, .42, 5);
    if (!lines.length || lines.length % 10) return null;
    const staves = [];
    for (let i = 0; i < lines.length; i += 5) {
      const staff = lines.slice(i, i + 5);
      const gaps = staff.slice(1).map((line, j) => line - staff[j]);
      const average = (staff[4] - staff[0]) / 4;
      if (average < 6 || average > 11 || Math.max(...gaps) - Math.min(...gaps) > 2) return null;
      staves.push(staff);
    }
    return staves;
  }

  function findBarlines(ink, upper, lower) {
    function verticalCoverage(x, staff) {
      let strokes = 0;
      const first = staff[0] + 1;
      const last = staff[4];
      for (let y = first; y < last; y++) {
        if (Math.max(ink.at(x - 1, y), ink.at(x, y), ink.at(x + 1, y)) > .37 * 255) strokes++;
      }
      return strokes / (last - first);
    }

    const centers = [];
    let first = null;
    for (let x = 1; x < ink.width; x++) {
      const strong = x < ink.width - 1
        && verticalCoverage(x, upper) > .92 && verticalCoverage(x, lower) > .92;
      if (strong) {
        first ??= x;
      } else if (first !== null) {
        const center = Math.round((first + x - 1) / 2);
        if (x - first <= 4 && center >= ink.width * .065 && center <= ink.width * .94) {
          if (centers.length && center - centers.at(-1) < 8) centers[centers.length - 1] = center;
          else centers.push(center);
        }
        first = null;
      }
    }
    return centers;
  }

  function staffAt(ink, lines, x) {
    const left = Math.max(0, x - 42);
    const right = Math.min(ink.width, x + 43);
    const ys = lines.map(line => {
      let best = line - 2;
      for (let y = line - 1; y <= line + 2; y++) {
        if (ink.sum(left, y, right, y + 1) > ink.sum(left, best, right, best + 1)) best = y;
      }
      return best;
    });
    const gap = (-2 * ys[0] - ys[1] + ys[3] + 2 * ys[4]) / 10;
    const top = ys.reduce((sum, y) => sum + y, 0) / 5 - 2 * gap;
    if (gap <= 0 || ys.some((y, i) => Math.abs(y - (top + gap * i)) > .9)) return null;
    return { top, gap };
  }

  function hasStem(ink, x0, x1, y0, y1) {
    if (x0 < 0 || x1 > ink.width || y0 < 0 || y1 > ink.height || x1 <= x0 || y1 <= y0) return false;
    for (let x = x0; x < x1; x++) {
      let filled = 0;
      for (let y = y0; y < y1; y++) {
        const left = Math.max(x0, x - 1);
        const right = Math.min(x1 - 1, x + 1);
        if (Math.max(ink.at(left, y), ink.at(x, y), ink.at(right, y)) > .37 * 255) filled++;
      }
      if (filled / (y1 - y0) >= .81) return true;
    }
    return false;
  }

  function measureHeads(ink, staff, left, right) {
    const x0 = Math.max(4, left + 8);
    const x1 = Math.min(ink.width - 4, right - 8);
    const y0 = Math.max(3, staff[0] - 31);
    const y1 = Math.min(ink.height - 3, staff[4] + 15);
    if (x1 <= x0 || y1 <= y0) return [];
    const width = x1 - x0;
    const height = y1 - y0;
    const response = new Float64Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        response[y * width + x] = ink.sum(x0 + x - 3, y0 + y - 2, x0 + x + 4, y0 + y + 3);
      }
    }

    function isPeak(x, y, value) {
      for (let yy = Math.max(0, y - 2); yy < Math.min(height, y + 3); yy++) {
        for (let xx = Math.max(0, x - 3); xx < Math.min(width, x + 4); xx++) {
          if (response[yy * width + xx] > value) return false;
        }
      }
      return true;
    }

    const candidates = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const strength = response[y * width + x];
        if (strength <= 35 * 255 * .8 || !isPeak(x, y, strength)) continue;
        const px = x + x0;
        const py = y + y0;
        const localStaff = staffAt(ink, staff, px);
        if (!localStaff) continue;
        const { top, gap } = localStaff;
        const position = (top - py) / (gap / 2);
        const step = Math.round(position);
        if (Math.abs(step - position) > .38) continue;
        const reach = Math.round(2.55 * gap);
        const near = Math.round(.43 * gap);
        const offset = Math.round(.98 * gap);
        const up = hasStem(ink, px + 2, px + offset + 1, py - reach, py - near);
        const down = hasStem(ink, px - offset, px - 1, py + near, py + reach);
        if (up || down) candidates.push({ x: px, y: py, step, up, down, strength });
      }
    }
    const distinct = [];
    for (const head of candidates.sort((a, b) => b.strength - a.strength)) {
      if (!distinct.some(other => Math.abs(head.x - other.x) <= 4 && Math.abs(head.y - other.y) <= 3)) {
        distinct.push(head);
      }
    }
    return distinct.sort((a, b) => a.x - b.x || a.y - b.y);
  }

  function pairHeads(heads) {
    const groups = [];
    for (const head of heads) {
      const last = groups.at(-1);
      if (last && head.x - last[0].x <= 8) last.push(head);
      else groups.push([head]);
    }
    return groups.map(group => {
      const pairs = [];
      for (const upper of group) {
        for (const lower of group) {
          if (upper.up && lower.down && upper.step - lower.step >= 2) pairs.push([upper, lower]);
        }
      }
      return {
        x: group.reduce((sum, head) => sum + head.x, 0) / group.length,
        pair: pairs.length === 1 ? pairs[0] : null
      };
    });
  }

  function findEvidence(ink, measureCount) {
    const staves = findStaves(ink);
    if (!staves) return null;
    const systems = [];
    let foundMeasures = 0;
    for (let i = 0; i < staves.length; i += 2) {
      const [upper, lower] = staves.slice(i, i + 2);
      const bars = findBarlines(ink, upper, lower);
      if (bars.length < 2) return null;
      systems.push({ upper, lower, bars });
      foundMeasures += bars.length - 1;
    }
    if (foundMeasures !== measureCount) return null;

    return systems.map(({ upper, lower, bars }) => bars.slice(1).map((right, index) => {
      // On each system, leave room for the printed clef and signatures.
      const left = bars[index] + (index === 0 ? 7 * Math.round((lower[4] - lower[0]) / 4) : 0);
      return [upper, lower].map(staff => pairHeads(measureHeads(ink, staff, left, right)));
    }));
  }

  function positions(notes) {
    let onset = 0;
    return notes.map(note => {
      const start = onset;
      onset += note.quarters;
      return start;
    });
  }

  function aligns(columns, tracks) {
    if (columns.length < 2 || tracks.some(track => track.length !== columns.length
      || track.some(note => !note.pitch || note.chord?.length))) return false;
    const [upper, lower] = tracks.map(positions);
    if (upper.some((start, index) => start !== lower[index])) return false;
    const width = columns.at(-1).x - columns[0].x;
    return width > 0 && columns.every(({ x }, index) =>
      Math.abs((x - columns[0].x) / width - upper[index] / upper.at(-1)) < .23);
  }

  function staffPosition(note, tonic) {
    return 7 * (4 + note.octave) + tonic + note.pitch - 1;
  }

  function proposedPitch(note, position, tonic, semitone) {
    const old = staffPosition(note, tonic);
    if (position === old || note.accidental) return null;
    const letter = ((position % 7) + 7) % 7;
    if (((old % 7) + 7) % 7 === letter && Math.abs(old - position) !== 7) return null;

    const relative = position - (4 * 7 + tonic);
    const octave = Math.floor(relative / 7);
    const degree = relative - 7 * octave;
    // The image check does not decide whether a local accidental changes the pitch.
    if (12 * (4 + octave) + semitone + SCALE[degree] !== 12 * Math.floor(position / 7) + SCALE[letter]) return null;
    return { pitch: degree + 1, octave };
  }

  function notesInTrack(measure, track) {
    return track === 0 ? measure.notes : measure.parts[track - 1].notes;
  }

  function tiedNotes(score) {
    const tied = new Set();
    for (let track = 0; track < SATB.length; track++) {
      const notes = score.measures.flatMap(measure => notesInTrack(measure, track));
      notes.forEach((note, index) => {
        if (note.tieToNext) {
          tied.add(note);
          tied.add(notes[index + 1]);
        }
      });
    }
    return tied;
  }

  window.verifyHarmonyPitches = function (score, canvas) {
    const key = /^([A-G])([#b♯♭]?)$/.exec(score.key.trim());
    if (!canvas || !key || score.incomplete || score.voiceLabels.join(",") !== SATB.join(",")
      || canvas.width < 600 || canvas.height < 500
      || score.measures.some((measure, index) => measure.number !== index + 1)) return null;

    const geometry = findEvidence(readInk(canvas), score.measures.length);
    if (!geometry) return null;
    const tonic = LETTERS.indexOf(key[1]);
    const semitone = SCALE[tonic] + (key[2] === "#" || key[2] === "♯" ? 1 : key[2] ? -1 : 0);
    const ties = tiedNotes(score);
    const edits = [];
    let checked = 0;
    let index = 0;
    for (const system of geometry) {
      const candidates = [[], []];
      for (const bar of system) {
        const measure = score.measures[index++];
        bar.forEach((columns, staffIndex) => {
          const first = staffIndex * 2;
          const tracks = [notesInTrack(measure, first), notesInTrack(measure, first + 1)];
          if (!aligns(columns, tracks)) return;
          columns.forEach(({ pair }, column) => {
            if (!pair) return;
            pair.forEach((head, lane) => candidates[staffIndex].push({
              note: tracks[lane][column],
              voice: first + lane,
              position: (staffIndex === 0 ? STAFF_TOP.treble : STAFF_TOP.bass) + head.step
            }));
          });
        });
      }
      for (const staff of candidates) {
        // Anchor the assumed SATB clef to at least one matching position in this system.
        if (!staff.some(({ note, position }) => staffPosition(note, tonic) === position)) continue;
        for (const { note, position, voice } of staff) {
          if (!voice) continue;
          checked++;
          if (ties.has(note)) continue;
          const pitch = proposedPitch(note, position, tonic, semitone);
          if (pitch) edits.push({ note, pitch });
        }
      }
    }
    for (const { note, pitch } of edits) Object.assign(note, pitch);
    return { checked, corrected: edits.length };
  };
})();
