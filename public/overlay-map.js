export function containContentBox(elementWidth, elementHeight, videoWidth, videoHeight) {
  const ew = Math.max(0, elementWidth);
  const eh = Math.max(0, elementHeight);
  const vw = Math.max(1, videoWidth);
  const vh = Math.max(1, videoHeight);
  if (ew === 0 || eh === 0) {
    return { offsetX: 0, offsetY: 0, width: ew, height: eh };
  }
  const elementAspect = ew / eh;
  const videoAspect = vw / vh;
  if (elementAspect > videoAspect) {
    const height = eh;
    const width = height * videoAspect;
    return { offsetX: (ew - width) / 2, offsetY: 0, width, height };
  }
  const width = ew;
  const height = width / videoAspect;
  return { offsetX: 0, offsetY: (eh - height) / 2, width, height };
}

export function videoPixelToContent(x, y, videoWidth, videoHeight, contentWidth, contentHeight) {
  return {
    x: (x / Math.max(1, videoWidth)) * contentWidth,
    y: (y / Math.max(1, videoHeight)) * contentHeight,
  };
}

export function clientPointToVideoPixel(clientX, clientY, contentRect, videoWidth, videoHeight) {
  const x = ((clientX - contentRect.left) / Math.max(1, contentRect.width)) * videoWidth;
  const y = ((clientY - contentRect.top) / Math.max(1, contentRect.height)) * videoHeight;
  return { x, y };
}
