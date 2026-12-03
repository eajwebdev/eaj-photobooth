<?php

use App\Models\User;
use Database\Seeders\AdminUserSeeder;
use Illuminate\Support\Facades\Hash;

it('signs the administrator in by username and opens the control room', function () {
    $admin = User::factory()->admin()->create();

    $response = $this->post('/login', [
        'username' => 'administrator',
        'password' => 'password',
    ]);

    $response->assertRedirect(route('admin', absolute: false));
    $this->assertAuthenticatedAs($admin);
});

it('keeps a guest signed out when the password is wrong', function () {
    User::factory()->admin()->create();

    $response = $this->post('/login', [
        'username' => 'administrator',
        'password' => 'wrong-password',
    ]);

    $response->assertSessionHasErrors(['username' => __('auth.failed')]);
    $this->assertGuest();
});

it('asks for a username or email when both are missing', function () {
    $this->post('/login', ['password' => 'password'])
        ->assertSessionHasErrors(['username', 'email']);

    $this->assertGuest();
});

it('lets a signed-in administrator use the admin API without a PIN', function () {
    adminHeaders('2468');

    $this->actingAs(User::factory()->admin()->create())
        ->getJson('/api/admin/stats')
        ->assertOk();
});

it('still asks a signed-in non-admin for the PIN', function () {
    adminHeaders('2468');

    $this->actingAs(User::factory()->create())
        ->getJson('/api/admin/stats')
        ->assertUnauthorized();
});

it('sends a signed-in administrator from the login page to the control room', function () {
    $this->actingAs(User::factory()->admin()->create())
        ->get('/login')
        ->assertRedirect(route('admin'));
});

it('seeds the administrator from .env and resets its password on a second run', function () {
    config([
        'photobooth.admin_user.username' => 'administrator',
        'photobooth.admin_user.password' => 'first-secret',
        'photobooth.admin_user.email' => null,
    ]);

    $this->seed(AdminUserSeeder::class);

    config(['photobooth.admin_user.password' => 'second-secret']);

    $this->seed(AdminUserSeeder::class);

    $admin = User::query()->where('username', 'administrator')->sole();

    expect($admin->is_admin)->toBeTrue()
        ->and($admin->email)->toBe('administrator@photobooth.local')
        ->and(Hash::check('second-secret', $admin->password))->toBeTrue();
});

it('creates no administrator when .env has no login', function () {
    config([
        'photobooth.admin_user.username' => null,
        'photobooth.admin_user.password' => null,
    ]);

    $this->seed(AdminUserSeeder::class);

    expect(User::query()->count())->toBe(0);
});
