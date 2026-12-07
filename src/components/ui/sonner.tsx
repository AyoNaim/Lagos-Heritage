import { Toaster as Sonner, type ToasterProps } from 'sonner';

export function Toaster(props: ToasterProps) {
  return (
    <Sonner
      theme="light"
      position="bottom-right"
      richColors
      closeButton
      visibleToasts={4}
      duration={4500}
      className="toaster group z-[100]"
      toastOptions={{
        classNames: {
          toast:
            'group toast bg-white text-stone-900 border border-stone-200 shadow-lg rounded-xl font-sans text-sm max-w-[calc(100vw-2rem)] sm:max-w-sm',
          description: 'text-stone-600 text-xs',
          actionButton: 'bg-[#14532D] text-white text-xs font-medium px-3 py-1.5 rounded-md',
          cancelButton: 'bg-stone-100 text-stone-700 text-xs font-medium px-3 py-1.5 rounded-md',
          closeButton: 'bg-white border border-stone-200 text-stone-500 hover:text-stone-900',
        },
      }}
      {...props}
    />
  );
}
