import { Link } from 'react-router-dom';

/** Unknown /tools/* address (the source project's NotFound page, pointed back at Tools). */
export function NotFoundPage() {
  return (
    <div className="max-w-[560px] mx-auto">
      <div className="bg-white border border-neutral-200 rounded p-6">
        <div className="text-11 uppercase tracking-[0.06em] text-neutral-500">404</div>
        <h1 className="text-20 font-semibold text-neutral-900 mt-1">Page not found</h1>
        <p className="text-13 text-neutral-500 mt-2">There is no tool at this address.</p>
        <div className="mt-4">
          <Link to="/tools" className="text-13 text-gold hover:text-gold-hover">
            Back to Tools
          </Link>
        </div>
      </div>
    </div>
  );
}
