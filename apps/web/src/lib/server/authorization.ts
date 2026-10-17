import '@tanstack/react-start/server-only';
import { getRequestHeaders } from '@tanstack/react-start/server';
import { isAdministrator } from '../runtime';
import { auth } from './auth';
export async function requireAdmin() {
 const session = await auth().api.getSession({headers:getRequestHeaders()});
 if(!session) throw new Response(JSON.stringify({error:{code:'unauthorized',message:'Sign in required'}}),{status:401});
 if(!isAdministrator(session)) throw new Response(JSON.stringify({error:{code:'forbidden',message:'Administrator access required'}}),{status:403});
 return session.user;
}
