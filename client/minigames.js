const WIRE_COLORS = [
  { id: 'red', label: '红线', hex: '#ef4444' },
  { id: 'blue', label: '蓝线', hex: '#38bdf8' },
  { id: 'gold', label: '金线', hex: '#facc15' },
  { id: 'green', label: '绿线', hex: '#4ade80' }
];

const POTION_BOTTLES = [
  { id: 'blue', icon: '🧪', name: '月光蓝液', hex: '#38bdf8' },
  { id: 'green', icon: '⚗️', name: '翡翠草露', hex: '#4ade80' },
  { id: 'gold', icon: '🍯', name: '琥珀蜜酿', hex: '#facc15' },
  { id: 'red', icon: '🍷', name: '绯红陈酿', hex: '#f43f5e' }
];

function shuffle(arr) {
  return [...arr].sort(() => Math.random() - 0.5);
}

export class ManorMinigames {
  constructor(modalEl, titleEl, bodyEl, closeBtn, audio, onComplete) {
    this.modal = modalEl;
    this.title = titleEl;
    this.body = bodyEl;
    this.audio = audio;
    this.onComplete = onComplete;
    this.activeTask = null;
    this.rafId = 0;

    closeBtn.addEventListener('click', () => this.close());
  }

  isOpen() {
    return Boolean(this.activeTask);
  }

  close() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.activeTask = null;
    this.modal.classList.add('hidden');
    this.body.innerHTML = '';
  }

  open(task) {
    this.close();
    this.activeTask = task;
    this.modal.classList.remove('hidden');
    this.title.textContent = `${task.icon || '🔧'} ${task.label || '庄园机关'}`;

    const kind = task.minigame || 'wires';
    if (kind === 'books') this.mountBooks(task);
    else if (kind === 'stove') this.mountStove(task);
    else if (kind === 'potion') this.mountPotion(task);
    else this.mountWires(task);
  }

  finish(task) {
    this.audio.playTaskDone();
    const doneTask = task;
    this.close();
    this.onComplete(doneTask);
  }

  mountWires(task) {
    const left = shuffle(WIRE_COLORS);
    const right = shuffle(WIRE_COLORS);
    let pickedLeft = null;
    const matched = new Set();

    const render = () => {
      this.body.innerHTML = `
        <div class="mg-hint">点击左侧彩线，再点右侧<strong>同色接口</strong>接通电路（已完成 ${matched.size}/4）</div>
        <div class="mg-wires">
          <div class="mg-col">
            ${left
              .map(
                (w) => `
              <button class="mg-wire-btn ${matched.has(w.id) ? 'done' : ''} ${pickedLeft === w.id ? 'picked' : ''}" data-side="l" data-id="${w.id}" style="border-color:${w.hex};color:${w.hex}">
                <span class="wire-swatch" style="background:${w.hex}"></span>${w.label}
              </button>`
              )
              .join('')}
          </div>
          <div class="mg-wire-mid">${matched.size === 4 ? '⚡ 通电成功！' : '⚡ →'}</div>
          <div class="mg-col">
            ${right
              .map(
                (w) => `
              <button class="mg-wire-btn ${matched.has(w.id) ? 'done' : ''}" data-side="r" data-id="${w.id}" style="border-color:${w.hex};color:${w.hex}">
                ${matched.has(w.id) ? '✓ 已连通' : w.label}<span class="wire-swatch" style="background:${w.hex}"></span>
              </button>`
              )
              .join('')}
          </div>
        </div>`;

      this.body.querySelectorAll('.mg-wire-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.id;
          if (matched.has(id)) return;
          this.audio.playUiClick();
          if (btn.dataset.side === 'l') {
            pickedLeft = id;
            render();
            return;
          }
          if (pickedLeft === id) {
            matched.add(id);
            pickedLeft = null;
            if (matched.size >= 4) {
              this.finish(task);
              return;
            }
            render();
          } else {
            pickedLeft = null;
            render();
          }
        });
      });
    };
    render();
  }

  mountBooks(task) {
    const books = shuffle([
      { n: 1, title: 'Ⅰ 庄园史', hex: '#ef4444' },
      { n: 2, title: 'Ⅱ 鹅语录', hex: '#38bdf8' },
      { n: 3, title: 'Ⅲ 密道图', hex: '#4ade80' },
      { n: 4, title: 'Ⅳ 鸭族谱', hex: '#facc15' }
    ]);
    let nextNum = 1;

    const render = () => {
      this.body.innerHTML = `
        <div class="mg-hint">按卷号顺序依次点击 <strong>Ⅰ → Ⅱ → Ⅲ → Ⅳ</strong> 放回书架！</div>
        <div class="mg-books">
          ${books
            .map(
              (b) => `
            <button class="mg-book ${b.n < nextNum ? 'done' : ''}" data-n="${b.n}" style="background:${b.hex}33;border-color:${b.hex}">
              <div style="font-size:20px;font-weight:900;color:${b.hex}">${b.title.split(' ')[0]}</div>
              <div style="font-size:12px">${b.title.split(' ')[1]}</div>
            </button>`
            )
            .join('')}
        </div>`;

      this.body.querySelectorAll('.mg-book').forEach((btn) => {
        btn.addEventListener('click', () => {
          const n = Number(btn.dataset.n);
          if (n === nextNum) {
            this.audio.playUiClick();
            nextNum++;
            if (nextNum > 4) {
              this.finish(task);
              return;
            }
            render();
          }
        });
      });
    };
    render();
  }

  mountStove(task) {
    let hits = 0;
    let pos = 10;
    let dir = 1;

    this.body.innerHTML = `
      <div class="mg-hint">指针滑入中间<strong>绿色火候区</strong>时点击「🔥 掌勺加料」（成功 <span id="mg-stove-cnt">0</span>/3 次）</div>
      <div class="mg-gauge-track">
        <div class="mg-gauge-zone"></div>
        <div id="mg-gauge-needle" class="mg-gauge-needle" style="left:10%"></div>
      </div>
      <button type="button" id="mg-stove-hit" class="primary" style="width:100%;margin-top:10px">🔥 掌勺加料！</button>
    `;

    const needle = this.body.querySelector('#mg-gauge-needle');
    const cntEl = this.body.querySelector('#mg-stove-cnt');
    const hitBtn = this.body.querySelector('#mg-stove-hit');

    const tick = () => {
      if (!this.activeTask) return;
      pos += dir * (1.7 + hits * 0.35);
      if (pos >= 94) {
        pos = 94;
        dir = -1;
      } else if (pos <= 6) {
        pos = 6;
        dir = 1;
      }
      if (needle) needle.style.left = `${pos}%`;
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);

    hitBtn.addEventListener('click', () => {
      if (pos >= 36 && pos <= 64) {
        this.audio.playUiClick();
        hits++;
        cntEl.textContent = String(hits);
        if (hits >= 3) this.finish(task);
      } else {
        hitBtn.textContent = '😅 火候偏了！再瞄准绿区点！';
        setTimeout(() => {
          if (hitBtn) hitBtn.textContent = '🔥 掌勺加料！';
        }, 550);
      }
    });
  }

  mountPotion(task) {
    const recipe = shuffle(POTION_BOTTLES).slice(0, 3);
    let step = 0;

    const render = () => {
      this.body.innerHTML = `
        <div class="mg-hint">按下方秘方顺序依次倒入 3 瓶药液：</div>
        <div class="mg-recipe">
          ${recipe
            .map(
              (r, i) =>
                `<span class="mg-recipe-pill ${i < step ? 'done' : ''}" style="border-color:${r.hex};color:${r.hex}">${i < step ? '✓' : r.icon} ${r.name}</span>`
            )
            .join('<span>→</span>')}
        </div>
        <div class="mg-potions">
          ${POTION_BOTTLES.map(
            (p) => `
            <button class="mg-potion-btn" data-id="${p.id}" style="border-color:${p.hex}">
              <div style="font-size:24px">${p.icon}</div>
              <div style="font-size:12px;color:${p.hex}">${p.name}</div>
            </button>`
          ).join('')}
        </div>`;

      this.body.querySelectorAll('.mg-potion-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (btn.dataset.id === recipe[step].id) {
            this.audio.playUiClick();
            step++;
            if (step >= recipe.length) {
              this.finish(task);
              return;
            }
            render();
          } else {
            step = 0;
            render();
          }
        });
      });
    };
    render();
  }
}
