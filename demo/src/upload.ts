// Spear demo: the app uploads with XMLHttpRequest (for the progress bar). Requests to the demo server
// go through the page's fetch instead, which answers them in the browser.

export function routeUploads(demoOrigin: string) {
  const Real = window.XMLHttpRequest;

  class DemoUpload extends Real {
    private demo?: { method: string; url: string };

    private headers: Record<string, string> = {};

    private answer?: { status: number; type: string; text: string };

    open(method: string, url: string | URL, ...rest: any[]) {
      const full = new URL(String(url), window.location.href);
      this.demo = full.origin === demoOrigin ? { method, url: full.href } : undefined;
      (super.open as any)(method, url, ...(rest.length ? rest : [true]));
    }

    setRequestHeader(name: string, value: string) {
      this.headers[name] = value;
      super.setRequestHeader(name, value);
    }

    send(body?: any) {
      if (!this.demo) {
        super.send(body);
        return;
      }
      const { method, url } = this.demo;
      window
        .fetch(url, { method, headers: this.headers, body })
        .then(async (res) => {
          this.answer = { status: res.status, type: res.headers.get('Content-Type') ?? '', text: await res.text() };
          const total = body?.size ?? 0;
          this.upload.dispatchEvent(new ProgressEvent('progress', { lengthComputable: true, loaded: total, total }));
          this.dispatchEvent(new ProgressEvent('load'));
        })
        .catch(() => this.dispatchEvent(new ProgressEvent('error')));
    }

    getResponseHeader(name: string) {
      if (!this.answer) return super.getResponseHeader(name);
      return name.toLowerCase() === 'content-type' ? this.answer.type : null;
    }

    get status() {
      return this.answer?.status ?? super.status;
    }

    get responseText() {
      return this.answer?.text ?? super.responseText;
    }

    get response() {
      if (!this.answer) return super.response;
      return this.responseType === 'json' ? JSON.parse(this.answer.text) : this.answer.text;
    }
  }

  window.XMLHttpRequest = DemoUpload;
}
