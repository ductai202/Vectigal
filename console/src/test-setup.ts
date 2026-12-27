// jsdom draws nothing, so it has no top layer and does not scroll. The browser tests cover the real dialog.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.open = false;
  setTimeout(() => this.dispatchEvent(new Event('close')));
};
window.scrollTo = () => undefined;
