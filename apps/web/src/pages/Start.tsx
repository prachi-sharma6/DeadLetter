import { lazy, Suspense } from 'react';
import { Loading } from '../components/ui';
import { useMe } from '../lib/session';

const Home = lazy(() => import('./Home'));
const Landing = lazy(() => import('./Landing'));

/** `/`: the landing page for visitors, the dashboard for signed-in users. */
export default function Start() {
  const me = useMe();
  if (me.isPending || (!me.data && me.isFetching)) return <Loading />;
  return <Suspense fallback={<Loading />}>{me.data ? <Home /> : <Landing />}</Suspense>;
}
