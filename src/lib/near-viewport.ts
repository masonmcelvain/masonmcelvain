const callbacks = new WeakMap<Element, () => void>();
let observer: IntersectionObserver | undefined;

/**
 * Runs a callback once, when an element comes within a viewport of the
 * screen. Returns a function that cancels it. Never fires for readers who
 * asked to save data, so they only load what they reach for.
 */
export function onNearViewport(element: Element, callback: () => void) {
   const { connection } = navigator as Navigator & {
      connection?: { saveData?: boolean };
   };
   if (connection?.saveData) return () => {};

   observer ??= new IntersectionObserver(
      (entries) => {
         for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            observer?.unobserve(entry.target);
            callbacks.get(entry.target)?.();
            callbacks.delete(entry.target);
         }
      },
      { rootMargin: "100% 0px" },
   );
   callbacks.set(element, callback);
   observer.observe(element);
   return () => {
      observer?.unobserve(element);
      callbacks.delete(element);
   };
}
