/**
 * sales-agent-ui.ts
 *
 * Main Lit web component for the A2UI Sales Agent.
 *
 * Architecture:
 *  - Sends user messages to the Python A2A server (/api/) via SSE fetch
 *  - Receives streaming text + A2UI JSON events from the server
 *  - Renders A2UI JSON using @a2ui/lit <a2ui-surface> component
 *  - Manages client-side cart state (faster than round-tripping to agent)
 */

import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';

//  Types 

interface CartItem {
  title: string;
  offerPrice: number;
  imageUrl: string;
}

interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
  a2uiJson?: string;   // raw A2UI JSON string if the response contains one
  products?: ProductItem[]; // parsed from a2ui data or PRODUCTS_JSON marker
}

interface ProductItem {
  title: string;
  offerPrice: number;
  imageUrl: string;
  articleType?: string;
  category?: string;
}

//  A2UI surface element (from @a2ui/lit) 
// We import the element registration only — the component renders via <a2ui-surface>
let a2uiLoaded = false;
async function ensureA2uiLoaded() {
  if (a2uiLoaded) return;
  try {
    await import('@a2ui/lit');
    a2uiLoaded = true;
  } catch {
    console.warn('[@a2ui/lit] not found — falling back to custom product renderer');
  }
}

//  Helper: parse A2UI JSON → product list 

function parseProductsFromA2ui(a2uiJson: string): ProductItem[] {
  try {
    const messages: unknown[] = JSON.parse(a2uiJson);
    const products: ProductItem[] = [];

    for (const msg of messages) {
      if (typeof msg !== 'object' || msg === null) continue;
      const m = msg as Record<string, unknown>;

      // Look for dataModelUpdate.contents[].key=="items" valueMap
      const dmu = m['dataModelUpdate'] as Record<string, unknown> | undefined;
      if (!dmu) continue;
      const contents = dmu['contents'] as Array<Record<string, unknown>> | undefined;
      if (!contents) continue;

      for (const c of contents) {
        if (c['key'] === 'items') {
          const valueMap = c['valueMap'] as Array<Record<string, unknown>> | undefined;
          if (!valueMap) continue;
          for (const item of valueMap) {
            const vm = item['valueMap'] as Array<Record<string, unknown>> | undefined;
            if (!vm) continue;
            const prod: Partial<ProductItem> = {};
            for (const field of vm) {
              const k = field['key'] as string;
              const v = field['valueString'] ?? field['valueNumber'];
              if (k === 'title') prod.title = String(v);
              if (k === 'offerPrice') prod.offerPrice = Number(v);
              if (k === 'imageUrl') prod.imageUrl = String(v);
              if (k === 'articleType') prod.articleType = String(v);
              if (k === 'category') prod.category = String(v);
            }
            if (prod.title) products.push(prod as ProductItem);
          }
        }
      }
    }
    return products;
  } catch {
    return [];
  }
}

// Also parse old-style <!-- PRODUCTS_JSON: [...] --> marker for fallback compat
function parseProductsFromMarker(text: string): ProductItem[] {
  const m = text.match(/<!--\s*PRODUCTS_JSON:\s*(\[.*?\])\s*-->/s);
  if (!m) return [];
  try {
    return JSON.parse(m[1]) as ProductItem[];
  } catch {
    return [];
  }
}

// Strip A2UI tags and PRODUCTS_JSON markers from display text
function cleanDisplayText(text: string): string {
  return text
    .replace(/<a2ui>[\s\S]*?<\/a2ui>/g, '')
    .replace(/<!--\s*PRODUCTS_JSON:[\s\S]*?-->/g, '')
    .trim();
}

//  Main component 

@customElement('sales-agent-ui')
export class SalesAgentUi extends LitElement {
  static styles = css`
    :host {
      display: flex;
      flex-direction: column;
      height: 100vh;
      background: #0b0b14;
      color: #e0e0f0;
      font-family: 'Inter', system-ui, sans-serif;
    }

    /*  Header  */
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 16px 24px;
      background: rgba(255,255,255,.03);
      border-bottom: 1px solid rgba(167,139,250,.15);
      backdrop-filter: blur(12px);
      flex-shrink: 0;
    }
    .header-title {
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 1.25rem;
      font-weight: 700;
      background: linear-gradient(135deg, #a78bfa, #60a5fa);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    .header-subtitle {
      font-size: 0.75rem;
      color: #6b7280;
      font-weight: 400;
      margin-top: 2px;
    }
    .cart-pill {
      display: flex;
      align-items: center;
      gap: 8px;
      background: rgba(167,139,250,.12);
      border: 1px solid rgba(167,139,250,.3);
      border-radius: 999px;
      padding: 6px 14px;
      cursor: pointer;
      font-size: 0.85rem;
      font-weight: 600;
      color: #a78bfa;
      transition: all .2s;
    }
    .cart-pill:hover { background: rgba(167,139,250,.22); }
    .cart-badge {
      background: #a78bfa;
      color: #fff;
      border-radius: 999px;
      padding: 2px 7px;
      font-size: 0.72rem;
      font-weight: 700;
    }

    /*  Layout  */
    .body {
      display: flex;
      flex: 1;
      overflow: hidden;
    }

    /*  Chat area  */
    .chat-panel {
      flex: 1;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .messages {
      flex: 1;
      overflow-y: auto;
      padding: 24px 20px;
      display: flex;
      flex-direction: column;
      gap: 16px;
      scroll-behavior: smooth;
    }
    .messages::-webkit-scrollbar { width: 4px; }
    .messages::-webkit-scrollbar-track { background: transparent; }
    .messages::-webkit-scrollbar-thumb { background: rgba(167,139,250,.3); border-radius: 4px; }

    /*  Message bubbles  */
    .msg { display: flex; flex-direction: column; gap: 6px; }
    .msg.user { align-items: flex-end; }
    .msg.assistant { align-items: flex-start; }
    .bubble {
      max-width: 72%;
      padding: 12px 16px;
      border-radius: 18px;
      line-height: 1.55;
      font-size: 0.9rem;
    }
    .user .bubble {
      background: linear-gradient(135deg, #7c3aed, #3b82f6);
      color: #fff;
      border-bottom-right-radius: 4px;
    }
    .assistant .bubble {
      background: rgba(255,255,255,.05);
      border: 1px solid rgba(255,255,255,.08);
      color: #e0e0f0;
      border-bottom-left-radius: 4px;
    }
    .msg-role {
      font-size: 0.72rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: .05em;
      color: #6b7280;
      padding: 0 4px;
    }

    /*  Product grid  */
    .product-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
      gap: 12px;
      margin-top: 12px;
      width: min(720px, 90vw);
    }
    .product-card {
      background: rgba(255,255,255,.04);
      border: 1px solid rgba(255,255,255,.08);
      border-radius: 14px;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      transition: all .2s;
      cursor: default;
    }
    .product-card:hover {
      background: rgba(167,139,250,.08);
      border-color: rgba(167,139,250,.3);
      transform: translateY(-2px);
    }
    .product-img {
      width: 100%;
      aspect-ratio: 1;
      object-fit: contain;
      border-radius: 10px;
      background: #fff;
      padding: 8px;
    }
    .product-title {
      font-size: 0.8rem;
      font-weight: 600;
      color: #e0e0f0;
      line-height: 1.3;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .product-type {
      font-size: 0.7rem;
      color: #6b7280;
    }
    .product-price {
      font-size: 1rem;
      font-weight: 700;
      color: #a78bfa;
    }
    .add-btn {
      background: linear-gradient(135deg, #7c3aed, #3b82f6);
      color: #fff;
      border: none;
      border-radius: 8px;
      padding: 7px 10px;
      font-size: 0.78rem;
      font-weight: 600;
      cursor: pointer;
      transition: opacity .15s, transform .1s;
      font-family: inherit;
    }
    .add-btn:hover { opacity: .9; transform: scale(1.02); }
    .add-btn:active { transform: scale(.97); }

    /*  Typing indicator  */
    .typing {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 12px 16px;
      background: rgba(255,255,255,.05);
      border: 1px solid rgba(255,255,255,.08);
      border-radius: 18px;
      border-bottom-left-radius: 4px;
      width: fit-content;
    }
    .typing span {
      width: 7px; height: 7px;
      border-radius: 50%;
      background: #a78bfa;
      animation: bounce .8s infinite;
    }
    .typing span:nth-child(2) { animation-delay: .15s; }
    .typing span:nth-child(3) { animation-delay: .3s; }
    @keyframes bounce {
      0%, 80%, 100% { transform: translateY(0); opacity: .5; }
      40% { transform: translateY(-6px); opacity: 1; }
    }

    /*  Input bar  */
    .input-bar {
      display: flex;
      gap: 10px;
      padding: 16px 20px;
      border-top: 1px solid rgba(255,255,255,.06);
      background: rgba(255,255,255,.02);
      flex-shrink: 0;
    }
    .chat-input {
      flex: 1;
      background: rgba(255,255,255,.06);
      border: 1px solid rgba(255,255,255,.1);
      border-radius: 14px;
      padding: 12px 18px;
      color: #e0e0f0;
      font-family: inherit;
      font-size: 0.9rem;
      outline: none;
      resize: none;
      transition: border-color .2s;
      min-height: 48px;
      max-height: 120px;
    }
    .chat-input::placeholder { color: #4b5563; }
    .chat-input:focus { border-color: rgba(167,139,250,.5); }
    .send-btn {
      background: linear-gradient(135deg, #7c3aed, #3b82f6);
      border: none;
      border-radius: 12px;
      width: 48px;
      height: 48px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: opacity .15s, transform .1s;
      flex-shrink: 0;
    }
    .send-btn:hover { opacity: .9; transform: scale(1.05); }
    .send-btn:active { transform: scale(.95); }
    .send-btn svg { fill: #fff; }
    .send-btn:disabled { opacity: .4; cursor: not-allowed; transform: none; }

    /*  Cart sidebar  */
    .cart-sidebar {
      width: 300px;
      border-left: 1px solid rgba(255,255,255,.06);
      display: flex;
      flex-direction: column;
      background: rgba(255,255,255,.02);
      overflow: hidden;
      transition: width .3s ease;
    }
    .cart-sidebar.hidden { width: 0; border: none; }
    .cart-header {
      padding: 18px 16px 12px;
      font-size: 1rem;
      font-weight: 700;
      color: #a78bfa;
      border-bottom: 1px solid rgba(255,255,255,.06);
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .cart-close {
      background: none;
      border: none;
      color: #6b7280;
      cursor: pointer;
      font-size: 1.1rem;
      line-height: 1;
    }
    .cart-items {
      flex: 1;
      overflow-y: auto;
      padding: 12px;
    }
    .cart-item {
      display: flex;
      gap: 10px;
      border-bottom: 1px solid rgba(255,255,255,.06);
      padding: 10px 0;
      align-items: center;
    }
    .cart-item img {
      width: 52px; height: 52px;
      object-fit: contain;
      border-radius: 8px;
      background: #fff;
      padding: 4px;
      flex-shrink: 0;
    }
    .cart-item-info { flex: 1; min-width: 0; }
    .cart-item-title {
      font-size: 0.78rem;
      font-weight: 600;
      color: #e0e0f0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cart-item-price {
      font-size: 0.82rem;
      color: #a78bfa;
      font-weight: 700;
    }
    .rm-btn {
      background: none;
      border: none;
      color: #6b7280;
      cursor: pointer;
      font-size: 1rem;
      padding: 4px;
      transition: color .15s;
    }
    .rm-btn:hover { color: #ef4444; }
    .cart-total {
      padding: 14px 16px;
      border-top: 1px solid rgba(255,255,255,.06);
      font-size: 1rem;
      font-weight: 700;
      color: #a78bfa;
      display: flex;
      justify-content: space-between;
    }
    .clear-btn {
      margin: 8px 12px 12px;
      background: rgba(239,68,68,.1);
      border: 1px solid rgba(239,68,68,.3);
      border-radius: 10px;
      color: #ef4444;
      padding: 8px;
      cursor: pointer;
      font-size: 0.82rem;
      font-weight: 600;
      font-family: inherit;
      transition: all .15s;
    }
    .clear-btn:hover { background: rgba(239,68,68,.2); }
    .cart-empty {
      text-align: center;
      padding: 40px 20px;
      color: #4b5563;
      font-size: 0.85rem;
    }

    /*  Toast notification  */
    .toast {
      position: fixed;
      bottom: 80px;
      left: 50%;
      transform: translateX(-50%) translateY(20px);
      background: rgba(167,139,250,.9);
      color: #fff;
      padding: 10px 20px;
      border-radius: 999px;
      font-size: 0.85rem;
      font-weight: 600;
      backdrop-filter: blur(8px);
      opacity: 0;
      transition: all .3s;
      pointer-events: none;
      white-space: nowrap;
      z-index: 100;
    }
    .toast.show {
      opacity: 1;
      transform: translateX(-50%) translateY(0);
    }
  `;

  @state() private messages: ChatMessage[] = [
    {
      role: 'assistant',
      text: 'Welcome! I\'m your Sales Assistant. What product are you looking for today?',
    }
  ];
  @state() private cart: CartItem[] = [];
  @state() private inputText = '';
  @state() private isLoading = false;
  @state() private showCart = false;
  @state() private toastText = '';
  @state() private showToast = false;

  private sessionId = crypto.randomUUID();
  private toastTimer?: number;

  connectedCallback() {
    super.connectedCallback();
    ensureA2uiLoaded();
  }

  //  Cart logic 

  private addToCart(product: ProductItem) {
    this.cart = [...this.cart, {
      title: product.title,
      offerPrice: product.offerPrice,
      imageUrl: product.imageUrl || '',
    }];
    this.showCartToast(`Added "${product.title}"`);
  }

  private removeFromCart(index: number) {
    this.cart = this.cart.filter((_, i) => i !== index);
  }

  private get cartTotal() {
    return this.cart.reduce((s, i) => s + i.offerPrice, 0);
  }

  private showCartToast(msg: string) {
    this.toastText = msg;
    this.showToast = true;
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => { this.showToast = false; }, 2500);
  }

  //  Agent communication 

  private async sendMessage() {
    const text = this.inputText.trim();
    if (!text || this.isLoading) return;

    this.inputText = '';
    this.messages = [...this.messages, { role: 'user', text }];
    this.isLoading = true;

    // Placeholder assistant message we'll fill
    const assistantIdx = this.messages.length;
    this.messages = [...this.messages, { role: 'assistant', text: '' }];

    try {
      const response = await fetch('/api/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'message/send',
          id: Date.now(),
          params: {
            sessionId: this.sessionId,
            message: {
              role: 'user',
              parts: [{ text }],
              messageId: crypto.randomUUID(),
            },
          },
        }),
      });

      if (!response.body) throw new Error('No response body');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let accumulated = '';
      let a2uiJson = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const chunk = decoder.decode(value, { stream: true });
        const lines = chunk.split('\n');

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          try {
            const event = JSON.parse(line.slice(6));
            if (event.type === 'text') {
              accumulated += event.content;
              // Update the placeholder message
              const msgs = [...this.messages];
              msgs[assistantIdx] = {
                role: 'assistant',
                text: cleanDisplayText(accumulated),
              };
              this.messages = msgs;
            } else if (event.type === 'a2ui') {
              a2uiJson = event.content;
            } else if (event.type === 'done') {
              // Final update with parsed products
              const a2uiProducts = a2uiJson ? parseProductsFromA2ui(a2uiJson) : [];
              const markerProducts = parseProductsFromMarker(accumulated);
              const products = a2uiProducts.length ? a2uiProducts : markerProducts;

              const msgs = [...this.messages];
              msgs[assistantIdx] = {
                role: 'assistant',
                text: cleanDisplayText(accumulated),
                a2uiJson: a2uiJson || undefined,
                products: products.length ? products : undefined,
              };
              this.messages = msgs;
            }
          } catch { /* ignore parse errors */ }
        }
      }
    } catch (e: unknown) {
      const msgs = [...this.messages];
      msgs[assistantIdx] = {
        role: 'assistant',
        text: `Error: ${e instanceof Error ? e.message : String(e)}`,
      };
      this.messages = msgs;
    } finally {
      this.isLoading = false;
      this.scrollToBottom();
    }
  }

  private scrollToBottom() {
    this.updateComplete.then(() => {
      const el = this.shadowRoot?.querySelector('.messages');
      if (el) el.scrollTop = el.scrollHeight;
    });
  }

  private handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      this.sendMessage();
    }
  }

  //  Render helpers 

  private renderProductGrid(products: ProductItem[]) {
    return html`
      <div class="product-grid">
        ${products.map(p => html`
          <div class="product-card">
            ${p.imageUrl ? html`
              <img class="product-img" src="${p.imageUrl}" alt="${p.title}" referrerpolicy="no-referrer"
                   @error=${(e: Event) => { (e.target as HTMLImageElement).style.display='none'; }} />
            ` : nothing}
            <div class="product-title">${p.title}</div>
            ${p.articleType ? html`<div class="product-type">${p.articleType}</div>` : nothing}
            <div class="product-price">₹${p.offerPrice?.toLocaleString('en-IN') ?? '—'}</div>
            <button class="add-btn" @click=${() => this.addToCart(p)}>Add to Cart</button>
          </div>
        `)}
      </div>
    `;
  }

  private renderMessage(msg: ChatMessage, idx: number) {
    const displayText = msg.text?.trim();
    return html`
      <div class="msg ${msg.role}" key="${idx}">
        <span class="msg-role">${msg.role === 'user' ? 'You' : 'Assistant'}</span>
        ${displayText ? html`<div class="bubble">${displayText}</div>` : nothing}
        ${msg.products?.length ? this.renderProductGrid(msg.products) : nothing}
      </div>
    `;
  }

  private renderCart() {
    const total = this.cartTotal;
    return html`
      <aside class="cart-sidebar ${this.showCart ? '' : 'hidden'}">
        <div class="cart-header">
          <span>Cart (${this.cart.length})</span>
          <button class="cart-close" @click=${() => { this.showCart = false; }}></button>
        </div>
        <div class="cart-items">
          ${this.cart.length === 0
            ? html`<div class="cart-empty">Your cart is empty</div>`
            : this.cart.map((item, i) => html`
              <div class="cart-item">
                ${item.imageUrl ? html`<img src="${item.imageUrl}" alt="${item.title}" referrerpolicy="no-referrer" />` : nothing}
                <div class="cart-item-info">
                  <div class="cart-item-title">${item.title}</div>
                  <div class="cart-item-price">₹${item.offerPrice.toLocaleString('en-IN')}</div>
                </div>
                <button class="rm-btn" @click=${() => this.removeFromCart(i)} title="Remove"></button>
              </div>
            `)}
        </div>
        ${this.cart.length > 0 ? html`
          <div class="cart-total">
            <span>Total</span>
            <span>₹${total.toLocaleString('en-IN')}</span>
          </div>
          <button class="clear-btn" @click=${() => { this.cart = []; }}>Clear Cart</button>
        ` : nothing}
      </aside>
    `;
  }

  render() {
    return html`
      <!-- Header -->
      <header class="header">
        <div>
          <div class="header-title">Sales Assistant</div>
          <div class="header-subtitle">Powered by Gemini · A2UI Protocol</div>
        </div>
        <button class="cart-pill" @click=${() => { this.showCart = !this.showCart; }}>
          Cart <span class="cart-badge">${this.cart.length}</span>
        </button>
      </header>

      <!-- Body -->
      <div class="body">
        <!-- Chat panel -->
        <div class="chat-panel">
          <div class="messages">
            ${this.messages.map((m, i) => this.renderMessage(m, i))}
            ${this.isLoading ? html`
              <div class="msg assistant">
                <span class="msg-role">Assistant</span>
                <div class="typing">
                  <span></span><span></span><span></span>
                </div>
              </div>
            ` : nothing}
          </div>

          <!-- Input bar -->
          <div class="input-bar">
            <textarea
              class="chat-input"
              placeholder="Ask about products, e.g. 'I want a shampoo under ₹300'…"
              .value=${this.inputText}
              @input=${(e: Event) => { this.inputText = (e.target as HTMLTextAreaElement).value; }}
              @keydown=${this.handleKeydown}
              rows="1"
            ></textarea>
            <button
              class="send-btn"
              @click=${this.sendMessage}
              ?disabled=${this.isLoading || !this.inputText.trim()}
              title="Send"
            >
              <svg width="20" height="20" viewBox="0 0 24 24">
                <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/>
              </svg>
            </button>
          </div>
        </div>

        <!-- Cart sidebar -->
        ${this.renderCart()}
      </div>

      <!-- Toast -->
      <div class="toast ${this.showToast ? 'show' : ''}">${this.toastText}</div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'sales-agent-ui': SalesAgentUi;
  }
}
