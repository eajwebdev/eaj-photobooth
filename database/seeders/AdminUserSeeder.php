<?php

namespace Database\Seeders;

use App\Models\User;
use Illuminate\Database\Seeder;

class AdminUserSeeder extends Seeder
{
    /**
     * Creates the Control room account from PHOTOBOOTH_ADMIN_USERNAME and
     * PHOTOBOOTH_ADMIN_PASSWORD. Running it again resets that account's
     * password to the one in .env, so .env stays the source of truth.
     */
    public function run(): void
    {
        $username = config('photobooth.admin_user.username');
        $password = config('photobooth.admin_user.password');

        if (! is_string($username) || $username === '' || ! is_string($password) || $password === '') {
            $this->command?->warn('No admin login set. Add PHOTOBOOTH_ADMIN_USERNAME and PHOTOBOOTH_ADMIN_PASSWORD to .env and run php artisan db:seed again.');

            return;
        }

        $email = config('photobooth.admin_user.email');

        User::query()->updateOrCreate(
            ['username' => $username],
            [
                'name' => 'Administrator',
                'email' => is_string($email) && $email !== '' ? $email : "{$username}@photobooth.local",
                'password' => $password,
                'is_admin' => true,
            ],
        );
    }
}
