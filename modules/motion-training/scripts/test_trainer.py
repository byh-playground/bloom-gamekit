import unittest
from motion_trainer import np, fit, train_latent


class MotionTraining(unittest.TestCase):
    def test_dimensions(self):
        for q, c, p, z in [(3, 2, 5, 2), (7, 4, 8, 3)]:
            rows = np.random.default_rng(5).normal(size=(128, q + c + 3*p + 1))
            def run(data):
                return train_latent(data, 12, 20, query_size=q, condition_size=c, pose_size=p, latent_size=z)
            model = run(rows)
            self.assertEqual(model, run(rows))
            for key, x, y in [('projector', q, z+1), ('stepper', z+c, z), ('decoder', z, p)]:
                self.assertEqual(len(model[key]['mean']), x)
                self.assertEqual(len(model[key]['weights']), y)
            with self.assertRaises(ValueError):
                run(rows[:, :-1])
            rows[0, 0] = np.nan
            with self.assertRaises(ValueError):
                run(rows)

    def test_no_empty_policy(self):
        with self.assertRaises(ValueError):
            fit(np.empty((0, 2)), np.empty((0, 1)), 8, 10, np.random.default_rng(4))


if __name__ == '__main__':
    unittest.main()
