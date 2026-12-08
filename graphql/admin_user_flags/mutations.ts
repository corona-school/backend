import { Arg, Authorized, Ctx, Field, InputType, Mutation, Resolver } from 'type-graphql';
import { Admin_user_flag as AdminUserFlag } from '../generated';
import { Role } from '../authorizations';
import { GraphQLJSON } from 'graphql-scalars';
import { prisma } from '../../common/prisma';
import { GraphQLContext } from '../context';
import { AdminUserFlagType } from '../../common/user/admin_user_flag';
import '../types/enums';

@InputType()
class AdminUserFlagCreateInput {
    @Field()
    userId: string;

    @Field((type) => AdminUserFlagType)
    flag: AdminUserFlagType;

    @Field(() => GraphQLJSON, { nullable: true })
    metadata?: any;
}

@Resolver((of) => AdminUserFlag)
export class AdminUserFlagMutationsResolver {
    @Mutation((returns) => AdminUserFlag)
    @Authorized(Role.ADMIN, Role.TRUSTED_SCREENER)
    async adminUserFlagCreate(@Ctx() context: GraphQLContext, @Arg('data') data: AdminUserFlagCreateInput) {
        return await prisma.admin_user_flag.create({
            data: {
                userId: data.userId,
                flag: data.flag,
                metadata: data.metadata,
                createdBy: context.user.userID,
            },
        });
    }

    @Mutation((returns) => Boolean)
    @Authorized(Role.ADMIN, Role.TRUSTED_SCREENER)
    async adminUserFlagDelete(@Arg('id') id: number) {
        await prisma.admin_user_flag.delete({ where: { id } });
        return true;
    }

    @Mutation((returns) => AdminUserFlag)
    @Authorized(Role.ADMIN, Role.TRUSTED_SCREENER)
    async adminUserFlagUpdate(@Arg('id') id: number, @Arg('metadata', () => GraphQLJSON, { nullable: true }) metadata: any) {
        return await prisma.admin_user_flag.update({ where: { id }, data: { metadata } });
    }
}
