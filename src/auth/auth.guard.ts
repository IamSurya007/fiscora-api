import { CanActivate, ExecutionContext, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { FirebaseAdminService } from './firebase-admin.service';
import { UsersService } from '../users/users.service';
import { IS_PUBLIC_KEY } from './public.decorator';

@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);

  constructor(
    private firebase: FirebaseAdminService,
    private usersService: UsersService,
    private reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers.authorization;

    if (!authHeader?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing token');
    }

    const token = authHeader.split('Bearer ')[1];

    let decoded: Awaited<ReturnType<FirebaseAdminService['verifyToken']>>;
    try {
      decoded = await this.firebase.verifyToken(token);
    } catch (err) {
      this.logger.warn(`Token rejected: ${(err as Error).message}`);
      throw new UnauthorizedException('Invalid or expired token');
    }

    // Outside the try: a database problem is a 500, not a 401. Clients sign the
    // user out on a 401, so a short outage would log everyone out.
    const dbUser = await this.usersService.findOrCreateFromFirebase(decoded);
    request.user = {
      ...decoded,
      ...dbUser,
      uid: dbUser.id, // For backward compatibility with @CurrentUser('uid')
    };
    return true;
  }
}
